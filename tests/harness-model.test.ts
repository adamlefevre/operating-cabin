import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { runTurn } from '../src/harness/loop'
import { adaptModel, parseSetting, resolveSetting } from '../src/harness/model'
import { loadRun, newRunId, saveRun } from '../src/harness/runs'
import type { HarnessEvent, Message, Tool } from '../src/harness/types'

// The seam between our loop and the AI SDK, checked offline with the SDK's own mock model:
// that one SDK call is one step, and that the history our loop builds is one the SDK accepts back.

const usage = { inputTokens: { total: 7, noCache: 7, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 3, text: 3, reasoning: undefined } }
const finish = (unified: 'stop' | 'tool-calls') => ({ type: 'finish' as const, finishReason: { unified, raw: undefined }, logprobs: undefined, usage })
const textChunks = (text: string) => [{ type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: text }, { type: 'text-end' as const, id: 't' }]
const toolCall = (id: string, name: string, input: unknown) => ({ type: 'tool-call' as const, toolCallId: id, toolName: name, input: JSON.stringify(input) })

function mock(steps: any[][]) {
  const prompts: any[] = []
  let next = 0
  const model = new MockLanguageModelV4({
    doStream: async (options: any) => {
      prompts.push(options.prompt)
      return { stream: simulateReadableStream({ chunks: steps[next++] }) }
    },
  })
  return { model: adaptModel('mock:model', model), prompts }
}

const echo: Tool = { name: 'echo', description: 'Echo', schema: z.object({ say: z.string() }), run: async ({ say }) => `said ${say}` }

async function turn(steps: any[][]) {
  const { model, prompts } = mock(steps)
  const events: HarnessEvent[] = []
  const history: Message[] = [{ role: 'user', content: 'hi' }]
  const result = await runTurn({ model, system: 'be brief', tools: [echo], approve: () => ({ allow: true }), sink: (e) => events.push(e), signal: new AbortController().signal, history })
  return { result, events, prompts }
}

describe('model adapter over the AI SDK', () => {
  it('streams text and reports usage', async () => {
    const { result, events, prompts } = await turn([[...textChunks('hello'), finish('stop')]])
    expect(result.stop).toBe('done')
    expect(events).toEqual([{ type: 'text', text: 'hello' }, { type: 'usage', usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10, finishReason: 'stop', model: 'mock-model-id' } }])
    expect(prompts).toHaveLength(1)
    expect(prompts[0][0]).toMatchObject({ role: 'system', content: 'be brief' })
  })

  it('records which model and provider the gateway used for a step', async () => {
    const gateway = {
      generationId: 'gen_1',
      cost: '0.0042',
      routing: {
        originalModelId: 'vercel/auto',
        canonicalSlug: 'vercel/auto',
        finalProvider: 'acme',
        modelAttempts: [{ canonicalSlug: 'acme/small', success: false }, { canonicalSlug: 'acme/large', success: true }],
      },
    }
    const { events } = await turn([[...textChunks('hello'), { ...finish('stop'), providerMetadata: { gateway } }]])
    expect(events.at(-1)).toEqual({
      type: 'usage',
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10, finishReason: 'stop', model: 'acme/large', provider: 'acme', generationId: 'gen_1', cost: 0.0042 },
    })
  })

  describe('explains where a step went', () => {
    /** One step's usage event, given what a provider package hands the SDK. */
    async function usageOf(cacheRead: number | undefined, reasoning: number | undefined, raw?: any, finishReason: any = { unified: 'stop', raw: 'end_turn' }) {
      const usage = { inputTokens: { total: 7, noCache: 7, cacheRead, cacheWrite: undefined }, outputTokens: { total: 3, text: undefined, reasoning }, raw }
      const { events } = await turn([[...textChunks('hello'), { ...finish('stop'), finishReason, usage }]])
      const last = events.at(-1)
      return last?.type === 'usage' ? last.usage : undefined
    }

    it('records cached input, reasoning and the finish reason', async () => {
      expect(await usageOf(4, 2)).toMatchObject({ cachedInputTokens: 4, reasoningTokens: 2, finishReason: 'stop' })
    })

    it('leaves out what the provider did not report, including zeros the SDK filled in', async () => {
      const none = await usageOf(undefined, undefined)
      const filled = await usageOf(0, 0, { prompt_tokens: 7, completion_tokens: 3, prompt_tokens_details: null })
      for (const usage of [none, filled]) {
        expect(usage).not.toHaveProperty('cachedInputTokens')
        expect(usage).not.toHaveProperty('reasoningTokens')
      }
    })

    it('keeps a zero the provider did report', async () => {
      const raw = { prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } }
      expect(await usageOf(0, 0, raw)).toMatchObject({ cachedInputTokens: 0, reasoningTokens: 0 })
    })

    it('leaves out a finish reason nobody gave, and keeps an unusual one', async () => {
      expect(await usageOf(1, 1, undefined, { unified: 'other', raw: undefined })).not.toHaveProperty('finishReason')
      expect(await usageOf(1, 1, undefined, { unified: 'other', raw: 'pause' })).toMatchObject({ finishReason: 'other' })
    })

    it('never puts reasoning text in an event', async () => {
      const reasoning = [{ type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', delta: 'SECRET THOUGHT' }, { type: 'reasoning-end', id: 'r' }]
      const { events } = await turn([[...reasoning, ...textChunks('hello'), finish('stop')]])
      expect(events.map((e) => e.type)).toEqual(['text', 'usage'])
      expect(JSON.stringify(events)).not.toContain('SECRET THOUGHT')
    })
  })

  it('falls back to the model id in the response when there is no gateway metadata', async () => {
    const { events } = await turn([[{ type: 'response-metadata', modelId: 'direct-model' }, ...textChunks('hello'), finish('stop')]])
    expect(events.at(-1)).toMatchObject({ type: 'usage', usage: { model: 'direct-model' } })
  })

  it('makes one model call per step and sends our tool result back in a form the SDK accepts', async () => {
    const { result, events, prompts } = await turn([
      [...textChunks('checking'), toolCall('c1', 'echo', { say: 'x' }), finish('tool-calls')],
      [...textChunks('done'), finish('stop')],
    ])
    expect(result.error).toBeUndefined()
    expect(result.stop).toBe('done')
    expect(prompts).toHaveLength(2)
    expect(events.find((e) => e.type === 'tool-result')).toMatchObject({ id: 'c1', status: 'ok', output: 'said x' })
    expect(result.history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    // What the provider was sent on the second step: the assistant's call, then exactly one result for it.
    const second = prompts[1]
    expect(second.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'tool'])
    expect(second[3].content).toHaveLength(1)
    expect(second[3].content[0]).toMatchObject({ type: 'tool-result', toolCallId: 'c1', output: { type: 'text', value: 'said x' } })
  })

  it('answers a call with invalid input and an unknown tool exactly once each', async () => {
    const { result, events, prompts } = await turn([
      [toolCall('c1', 'echo', { say: 5 }), toolCall('c2', 'nope', {}), finish('tool-calls')],
      [...textChunks('sorry'), finish('stop')],
    ])
    expect(result.error).toBeUndefined()
    expect(events.filter((e) => e.type === 'tool-result').map((e) => e.status)).toEqual(['error', 'error'])
    const results = prompts[1].filter((m: any) => m.role === 'tool').flatMap((m: any) => m.content)
    expect(results.map((p: any) => p.toolCallId)).toEqual(['c1', 'c2'])
  })

  it('sends a saved and reloaded history back unchanged, reasoning signatures included', async () => {
    const signed = { acme: { signature: 'sig' } }
    const reasoning = [{ type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', delta: 'hmm' }, { type: 'reasoning-end', id: 'r', providerMetadata: signed }]
    const { result } = await turn([
      [...reasoning, toolCall('c1', 'echo', { say: 'x' }), finish('tool-calls')],
      [...textChunks('done'), finish('stop')],
    ])
    const dir = await mkdtemp(join(tmpdir(), 'harness-runs-'))
    const id = newRunId()
    await saveRun(dir, { id, model: 'mock:model', cwd: '/wt', history: result.history })
    const { history } = await loadRun(dir, id)

    const send = async (messages: Message[]) => {
      const { model, prompts } = mock([[...textChunks('ok'), finish('stop')]])
      for await (const _ of model.stream({ system: 's', messages: [...messages, { role: 'user', content: 'more' }], tools: [echo], signal: new AbortController().signal }));
      return prompts[0]
    }
    const sent = await send(history)
    expect(sent).toEqual(await send(result.history))
    expect(sent.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user'])
    expect(sent[2].content[0]).toMatchObject({ type: 'reasoning', text: 'hmm', providerOptions: signed })
  })

  it('surfaces a provider error as a stopped turn', async () => {
    const { result } = await turn([[{ type: 'error', error: new Error('overloaded') }]])
    expect(result.stop).toBe('error')
    expect(result.error).toContain('overloaded')
  })
})

describe('model setting', () => {
  it('splits provider from model on the first colon only', () => {
    expect(parseSetting('gateway:vendor/model:free')).toEqual({ provider: 'gateway', modelId: 'vendor/model:free' })
    expect(() => parseSetting('vendor/model')).toThrow(/provider:model/)
    expect(() => parseSetting('ollama:x')).toThrow(/provider:model/)
  })

  it('prefers the flag over the environment and fails clearly with neither', () => {
    expect(resolveSetting('openai:a', { HARNESS_MODEL: 'anthropic:b' })).toBe('openai:a')
    expect(resolveSetting(undefined, { HARNESS_MODEL: 'anthropic:b' })).toBe('anthropic:b')
    expect(() => resolveSetting(undefined, {})).toThrow(/No model chosen/)
  })
})
