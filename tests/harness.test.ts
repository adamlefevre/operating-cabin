import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { preview } from '../src/harness/cli'
import { guardCommand, HIDDEN_ENV, isSecretPath, withoutProviderKeys } from '../src/harness/guard'
import { EXIT_CODES, isLinkedWorktree, parseMaxCost, runHeadless, worktreePolicy } from '../src/harness/headless'
import { runTurn } from '../src/harness/loop'
import { describeCall, interactivePolicy, visible } from '../src/harness/permissions'
import { buildSystemPrompt } from '../src/harness/prompt'
import { loadRun, newRunId, RUNS_DIR } from '../src/harness/runs'
import { capOutput, collectOutput, createTools, LIMITS, resolveInside, type ShellExec } from '../src/harness/tools'
import type { ApprovalPolicy, HarnessEvent, Message, Model, Tool, ToolCall } from '../src/harness/types'

// Everything here is offline: a scripted fake model, no provider SDK, no terminal, no real shell.

interface Step {
  text?: string
  calls?: ToolCall[]
  throws?: Error
  /** What the step says it cost. Left out, it reports no cost. */
  cost?: number
  /** Emit the text, then hang until the turn is aborted, as a real stream would. */
  hangUntilAbort?: boolean
}

function fakeModel(steps: Step[]): Model & { requests: Message[][] } {
  const requests: Message[][] = []
  let next = 0
  return {
    id: 'fake:model',
    requests,
    async *stream({ messages, signal }) {
      requests.push([...messages])
      const step = steps[next++]
      if (!step) throw new Error('fake model ran out of steps')
      if (step.throws) throw step.throws
      if (step.text) yield { type: 'text', text: step.text }
      if (step.hangUntilAbort) {
        if (!signal.aborted) await new Promise((r) => signal.addEventListener('abort', r, { once: true }))
        throw new Error('The request was aborted.')
      }
      for (const call of step.calls ?? []) yield { type: 'tool-call', call }
      const content = [
        ...(step.text ? [{ type: 'text', text: step.text }] : []),
        ...(step.calls ?? []).map((c) => ({ type: 'tool-call', toolCallId: c.id, toolName: c.name, input: c.input })),
      ]
      yield { type: 'finish', messages: [{ role: 'assistant', content }], usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, ...(step.cost !== undefined && { cost: step.cost }) } }
    },
  }
}

const call = (id: string, name: string, input: unknown = {}): ToolCall => ({ id, name, input })
const allowAll: ApprovalPolicy = () => ({ allow: true })
const refuseAll: ApprovalPolicy = () => ({ allow: false, reason: 'not today' })
const user = (content: string): Message[] => [{ role: 'user', content }]

/** Every tool call in an assistant message is answered exactly once by the tool message right after it. */
function expectValid(history: Message[]) {
  history.forEach((message, i) => {
    if (message.role === 'tool') expect(history[i - 1]?.role).toBe('assistant')
    if (message.role !== 'assistant') return
    const asked = (message.content as { type: string; toolCallId: string }[]).filter((p) => p.type === 'tool-call').map((p) => p.toolCallId)
    if (asked.length === 0) return
    const following = history[i + 1]
    expect(following?.role).toBe('tool')
    expect((following as Extract<Message, { role: 'tool' }>).content.map((p) => p.toolCallId)).toEqual(asked)
  })
}

async function runWith(steps: Step[], over: { tools?: Tool[]; approve?: ApprovalPolicy; maxSteps?: number; maxCost?: number; controller?: AbortController; onEvent?: (e: HarnessEvent) => void } = {}) {
  const model = fakeModel(steps)
  const events: HarnessEvent[] = []
  const controller = over.controller ?? new AbortController()
  const { z } = await import('zod')
  const echo: Tool = { name: 'echo', description: 'echo', schema: z.object({ say: z.string() }), run: async ({ say }) => `said ${say}` }
  const boom: Tool = { name: 'boom', description: 'boom', schema: z.object({}), run: async () => { throw new Error('it broke') } }
  const result = await runTurn({
    model,
    system: 'sys',
    tools: over.tools ?? [echo, boom],
    approve: over.approve ?? allowAll,
    sink: (e) => {
      events.push(e)
      over.onEvent?.(e)
    },
    signal: controller.signal,
    history: user('hi'),
    maxSteps: over.maxSteps,
    maxCost: over.maxCost,
  })
  const results = events.filter((e) => e.type === 'tool-result')
  return { ...result, events, results, model }
}

describe('loop', () => {
  it('returns a plain reply and reports text and usage', async () => {
    const r = await runWith([{ text: 'hello' }])
    expect(r.stop).toBe('done')
    expect(r.history).toHaveLength(2)
    expect(r.events).toEqual([{ type: 'text', text: 'hello' }, { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }])
  })

  it('runs a tool call and sends the result back to the model', async () => {
    const r = await runWith([{ calls: [call('c1', 'echo', { say: 'x' })] }, { text: 'done' }])
    expect(r.stop).toBe('done')
    expect(r.results).toMatchObject([{ id: 'c1', status: 'ok', output: 'said x' }])
    expect(r.model.requests[1].at(-1)).toEqual({
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'echo', output: { type: 'text', value: 'said x' } }],
    })
    expect(r.events.filter((e) => e.type === 'usage')).toHaveLength(2)
    expectValid(r.history)
  })

  it('answers every call when a step has several, including a bad one', async () => {
    const r = await runWith([
      { calls: [call('a', 'echo', { say: '1' }), call('b', 'nope'), call('c', 'echo', { say: 3 }), call('d', 'echo', { say: '4' })] },
      { text: 'ok' },
    ])
    expect(r.results.map((e) => e.status)).toEqual(['ok', 'error', 'error', 'ok'])
    expect(r.results[1].output).toContain('Unknown tool "nope"')
    expect(r.results[2].output).toContain('Invalid input for echo')
    expectValid(r.history)
  })

  it('gives a refusal back as that call\'s result and carries on', async () => {
    const r = await runWith([{ calls: [call('a', 'echo', { say: '1' })] }, { text: 'understood' }], { approve: refuseAll })
    expect(r.stop).toBe('done')
    expect(r.results).toMatchObject([{ status: 'refused', output: 'Refused: not today' }])
    expect(r.history.at(-1)).toMatchObject({ role: 'assistant' })
    expectValid(r.history)
  })

  it('turns a thrown tool error into an error result', async () => {
    const r = await runWith([{ calls: [call('a', 'boom')] }, { text: 'sorry' }])
    expect(r.results).toMatchObject([{ status: 'error', output: 'it broke' }])
    expect((r.history[2] as Extract<Message, { role: 'tool' }>).content[0].output).toEqual({ type: 'error-text', value: 'it broke' })
    expectValid(r.history)
  })

  it('stops at the turn cap with a valid history', async () => {
    const again = (id: string): Step => ({ calls: [call(id, 'echo', { say: id })] })
    const r = await runWith([again('1'), again('2'), again('3')], { maxSteps: 2 })
    expect(r.stop).toBe('turn-cap')
    expect(r.model.requests).toHaveLength(2)
    expect(r.history.at(-1)?.role).toBe('tool')
    expectValid(r.history)
  })

  describe('cost limit', () => {
    const spends = (id: string, cost?: number): Step => ({ calls: [call(id, 'echo', { say: id }), call(`${id}2`, 'nope')], cost })
    const warnings = (events: HarnessEvent[]) => events.flatMap((e) => (e.type === 'warning' ? [e.message] : []))

    it('starts no further step once the limit is reached, and still answers every call', async () => {
      const r = await runWith([spends('a', 0.2), spends('b', 0.4), spends('c', 0.1)], { maxCost: 0.5 })
      expect(r).toMatchObject({ stop: 'cost-limit', spend: { knownCost: 0.6, stepsWithoutCost: 0 } })
      expect(r.model.requests).toHaveLength(2)
      expect(r.results.map((e) => e.id)).toEqual(['a', 'a2', 'b', 'b2'])
      expect(warnings(r.events)).toEqual([])
      expectValid(r.history)
    })

    it('counts reaching the limit exactly, without floating-point drift', async () => {
      expect(0.7 + 0.1).toBeLessThan(0.8)
      const r = await runWith([spends('a', 0.7), spends('b', 0.1), spends('c', 0.1)], { maxCost: 0.8 })
      expect(r).toMatchObject({ stop: 'cost-limit', spend: { knownCost: 0.8 } })
      expect(r.model.requests).toHaveLength(2)
    })

    it('is done, not stopped, when the step that reaches the limit is the last one anyway', async () => {
      const r = await runWith([{ text: 'finished', cost: 2 }], { maxCost: 1 })
      expect(r).toMatchObject({ stop: 'done', spend: { knownCost: 2 } })
    })

    it('says so and stops when a step reports no cost, and never counts it as $0', async () => {
      const r = await runWith([spends('a', 0.2), spends('b'), spends('c', 0.1)], { maxCost: 5 })
      const said = 'The cost limit of $5 cannot be enforced: model step 2 reported no cost.'
      expect(r).toMatchObject({ stop: 'error', error: said, spend: { knownCost: 0.2, stepsWithoutCost: 1 } })
      expect(warnings(r.events)).toEqual([said])
      expect(r.model.requests).toHaveLength(2)
      expectValid(r.history)
    })

    it('says so even when the step without a cost finishes the task', async () => {
      const r = await runWith([{ text: 'finished' }], { maxCost: 1 })
      expect(r).toMatchObject({ stop: 'done', spend: { knownCost: 0, stepsWithoutCost: 1 } })
      expect(warnings(r.events)).toHaveLength(1)
    })

    it('accepts a reported cost of 0', async () => {
      const r = await runWith([spends('a', 0), { text: 'ok', cost: 0 }], { maxCost: 1 })
      expect(r).toMatchObject({ stop: 'done', spend: { knownCost: 0, stepsWithoutCost: 0 } })
      expect(warnings(r.events)).toEqual([])
    })

    it('carries on without costs, and says nothing, when no limit is set', async () => {
      const r = await runWith([spends('a'), { text: 'ok', cost: 0.3 }])
      expect(r).toMatchObject({ stop: 'done', spend: { knownCost: 0.3, stepsWithoutCost: 1 } })
      expect(warnings(r.events)).toEqual([])
    })

    it('counts a step that failed part-way as one without a known cost', async () => {
      const r = await runWith([spends('a', 0.2), { throws: new Error('overloaded') }])
      expect(r).toMatchObject({ stop: 'error', spend: { knownCost: 0.2, stepsWithoutCost: 1 } })
    })
  })

  it('drops the partial assistant message when aborted mid-step', async () => {
    const controller = new AbortController()
    const r = await runWith([{ text: 'thinking', hangUntilAbort: true }], { controller, onEvent: (e) => e.type === 'text' && controller.abort() })
    expect(r.stop).toBe('aborted')
    expect(r.history).toEqual(user('hi'))
  })

  it('marks unanswered calls as interrupted when aborted between tools', async () => {
    const controller = new AbortController()
    const r = await runWith(
      [{ calls: [call('a', 'echo', { say: '1' }), call('b', 'echo', { say: '2' }), call('c', 'echo', { say: '3' })] }],
      { controller, onEvent: (e) => e.type === 'tool-result' && e.id === 'a' && controller.abort() },
    )
    expect(r.stop).toBe('aborted')
    expect(r.results.map((e) => e.status)).toEqual(['ok', 'interrupted', 'interrupted'])
    expect(r.model.requests).toHaveLength(1)
    expectValid(r.history)
  })

  it('reports a model error and keeps the history as it was', async () => {
    const r = await runWith([{ throws: new Error('rate limited') }])
    expect(r).toMatchObject({ stop: 'error', error: 'rate limited', history: user('hi') })
  })

  it('treats an approval check that throws as a refusal', async () => {
    const r = await runWith([{ calls: [call('a', 'echo', { say: '1' })] }, { text: 'ok' }], { approve: () => { throw new Error('closed') } })
    expect(r.results).toMatchObject([{ status: 'refused' }])
    expectValid(r.history)
  })

  it('does not mutate the history it was given', async () => {
    const history = user('hi')
    await runTurn({ model: fakeModel([{ text: 'x' }]), system: '', tools: [], approve: allowAll, sink: () => {}, signal: new AbortController().signal, history })
    expect(history).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------------------------

async function sandboxDir() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'harness-')))
  const root = join(base, 'Work')
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(base, 'outside'))
  await writeFile(join(base, 'outside', 'secret.txt'), 'outside secret')
  await writeFile(join(root, 'src', 'a.ts'), 'export const alpha = 1\nexport const beta = 2\n')
  await writeFile(join(root, '.env'), 'TOKEN=abc')
  return { base, root }
}

async function toolbox(root: string, shell?: ShellExec) {
  const tools = await createTools({ cwd: root, shell })
  const signal = new AbortController().signal
  const run = (name: string, input: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name)!
    return tool.run(tool.schema.parse(input), { signal })
  }
  return { tools, run }
}

describe('tools: paths', () => {
  it('refuses paths outside the working directory', async () => {
    const { base, root } = await sandboxDir()
    const { run } = await toolbox(root)
    await expect(run('read', { path: '../outside/secret.txt' })).rejects.toThrow(/outside the working directory/)
    await expect(run('read', { path: join(base, 'outside', 'secret.txt') })).rejects.toThrow(/outside the working directory/)
    await expect(run('edit', { path: '..\\outside\\new.txt', old_string: '', new_string: 'x' })).rejects.toThrow(/outside the working directory/)
    await expect(run('search', { pattern: 'secret', path: '..' })).rejects.toThrow(/outside the working directory/)
    // A sibling whose name merely starts with the root's name is still outside.
    await mkdir(join(base, 'Workshop'))
    await expect(resolveInside(root, '../Workshop/x.txt')).rejects.toThrow(/outside/)
  })

  it('refuses a junction that leads outside, for existing and new files', async () => {
    const { base, root } = await sandboxDir()
    await symlink(join(base, 'outside'), join(root, 'link'), 'junction')
    const { run } = await toolbox(root)
    await expect(run('read', { path: 'link/secret.txt' })).rejects.toThrow(/outside the working directory/)
    await expect(run('edit', { path: 'link/new.txt', old_string: '', new_string: 'x' })).rejects.toThrow(/outside the working directory/)
    expect(await run('search', { pattern: 'secret' })).toMatch(/^No matches/)
  })

  it.runIf(process.platform === 'win32')('compares paths without regard to case on Windows', async () => {
    const { root } = await sandboxDir()
    const { run } = await toolbox(root.toUpperCase())
    expect(await run('read', { path: 'SRC/A.TS' })).toContain('alpha')
    expect(await run('read', { path: join(root.toLowerCase(), 'src', 'a.ts') })).toContain('alpha')
  })

  it('refuses secret files and .git in every file tool', async () => {
    const { root } = await sandboxDir()
    await writeFile(join(root, 'src', '.env.local'), 'TOKEN=def')
    const { run } = await toolbox(root)
    await expect(run('read', { path: '.env' })).rejects.toThrow(/may hold secrets/)
    await expect(run('read', { path: 'src/.ENV.local' })).rejects.toThrow(/may hold secrets/)
    await expect(run('edit', { path: '.env.production', old_string: '', new_string: 'x' })).rejects.toThrow(/may hold secrets/)
    await expect(run('edit', { path: '.env', old_string: 'abc', new_string: 'x' })).rejects.toThrow(/may hold secrets/)
    await expect(run('search', { pattern: 'TOKEN', path: '.env' })).rejects.toThrow(/may hold secrets/)
    await writeFile(join(root, 'server.key'), 'TOKEN=ghi')
    await expect(run('read', { path: 'server.key' })).rejects.toThrow(/may hold secrets/)
    await expect(run('read', { path: '.ssh/config' })).rejects.toThrow(/may hold secrets/)
    expect(await run('search', { pattern: 'TOKEN' })).toMatch(/^No matches/)
    await expect(run('edit', { path: '.git/hooks/pre-commit', old_string: '', new_string: 'x' })).rejects.toThrow(/inside \.git/)
  })

  it('lets a template such as .env.example through', async () => {
    const { root } = await sandboxDir()
    await writeFile(join(root, '.env.example'), 'TOKEN=')
    const { run } = await toolbox(root)
    expect(await run('read', { path: '.env.example' })).toContain('TOKEN=')
  })
})

describe('tools: read, search, edit, shell', () => {
  it('reads with line numbers and a range', async () => {
    const { root } = await sandboxDir()
    const { run } = await toolbox(root)
    expect(await run('read', { path: 'src/a.ts' })).toBe('1\texport const alpha = 1\n2\texport const beta = 2\n')
    expect(await run('read', { path: 'src/a.ts', start_line: 2 })).toBe('2\texport const beta = 2\n\n[Lines 2-2 of 2.]')
    await expect(run('read', { path: 'src/missing.ts' })).rejects.toThrow(/No such file/)
    await expect(run('read', { path: 'src' })).rejects.toThrow(/is a directory/)
  })

  it('caps a long read and says how to get the rest', async () => {
    const { root } = await sandboxDir()
    await writeFile(join(root, 'big.txt'), Array.from({ length: LIMITS.readLines + 50 }, (_, i) => `line ${i + 1}`).join('\n'))
    const { run } = await toolbox(root)
    const out = await run('read', { path: 'big.txt' })
    expect(out).toContain(`${LIMITS.readLines}\tline ${LIMITS.readLines}\n`)
    expect(out).not.toContain(`\tline ${LIMITS.readLines + 1}`)
    expect(out).toContain(`[Truncated: showing lines 1-${LIMITS.readLines} of ${LIMITS.readLines + 50}. Call read again with start_line ${LIMITS.readLines + 1}`)
  })

  it('searches, skipping ignored directories and binary files', async () => {
    const { root } = await sandboxDir()
    for (const dir of ['node_modules/pkg', '.git', 'out', 'dist']) {
      await mkdir(join(root, dir), { recursive: true })
      await writeFile(join(root, dir, 'x.ts'), 'const alpha = 0')
    }
    await writeFile(join(root, 'image.bin'), Buffer.from([0x61, 0x6c, 0x70, 0x68, 0x61, 0x00, 0x01]))
    const { run } = await toolbox(root)
    expect(await run('search', { pattern: 'alpha' })).toBe('src/a.ts:1: export const alpha = 1')
    expect(await run('search', { pattern: 'ALPHA', ignore_case: true, path: 'src' })).toBe('src/a.ts:1: export const alpha = 1')
    await expect(run('search', { pattern: '(' })).rejects.toThrow(/Invalid regular expression/)
  })

  it('caps the number of search matches', async () => {
    const { root } = await sandboxDir()
    await writeFile(join(root, 'many.txt'), 'hit\n'.repeat(LIMITS.searchMatches + 20))
    const { run } = await toolbox(root)
    const out = await run('search', { pattern: 'hit' })
    expect(out.split('\n').filter((l) => l.startsWith('many.txt:'))).toHaveLength(LIMITS.searchMatches)
    expect(out).toContain(`[Stopped at ${LIMITS.searchMatches} matches`)
  })

  it('edits only when the old text matches exactly once', async () => {
    const { root } = await sandboxDir()
    const { run } = await toolbox(root)
    const file = join(root, 'src', 'a.ts')
    await expect(run('edit', { path: 'src/a.ts', old_string: 'gamma', new_string: 'x' })).rejects.toThrow(/was not found/)
    await expect(run('edit', { path: 'src/a.ts', old_string: 'export const', new_string: 'x' })).rejects.toThrow(/appears 2 times/)
    await expect(run('edit', { path: 'src/a.ts', old_string: '', new_string: 'x' })).rejects.toThrow(/already exists/)
    await expect(run('edit', { path: 'src/none.ts', old_string: 'a', new_string: 'b' })).rejects.toThrow(/No such file/)
    expect(await readFile(file, 'utf8')).toBe('export const alpha = 1\nexport const beta = 2\n')

    expect(await run('edit', { path: 'src/a.ts', old_string: 'alpha = 1', new_string: 'alpha = $1 + $&' })).toBe('Edited src/a.ts.')
    expect(await readFile(file, 'utf8')).toBe('export const alpha = $1 + $&\nexport const beta = 2\n')
  })

  it('creates a new file, with its folders, from an empty old string', async () => {
    const { root } = await sandboxDir()
    const { run } = await toolbox(root)
    expect(await run('edit', { path: 'new/deep/b.ts', old_string: '', new_string: 'one\ntwo\n' })).toMatch(/^Created new\/deep\/b\.ts/)
    expect(await readFile(join(root, 'new', 'deep', 'b.ts'), 'utf8')).toBe('one\ntwo\n')
  })

  it('matches across lines in a file with Windows line endings and keeps them', async () => {
    const { root } = await sandboxDir()
    await writeFile(join(root, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\n')
    const { run } = await toolbox(root)
    await run('edit', { path: 'crlf.txt', old_string: 'one\ntwo', new_string: 'one\n2\nand' })
    expect(await readFile(join(root, 'crlf.txt'), 'utf8')).toBe('one\r\n2\r\nand\r\nthree\r\n')
  })

  it('runs shell through the injected executor, in the working directory', async () => {
    const { root } = await sandboxDir()
    const seen: unknown[] = []
    const { run } = await toolbox(root, async (command, opts) => {
      seen.push({ command, cwd: opts.cwd, timeoutMs: opts.timeoutMs })
      return { exitCode: 1, output: 'x'.repeat(LIMITS.shellChars * 2) + 'THE END\n', timedOut: false }
    })
    const out = await run('shell', { command: 'pnpm test', timeout_seconds: 5 })
    expect(seen).toEqual([{ command: 'pnpm test', cwd: root, timeoutMs: 5000 }])
    expect(out).toMatch(/^Exit code 1\./)
    expect(out).toContain('characters left out of the middle')
    expect(out.endsWith('THE END')).toBe(true)
    expect(out.length).toBeLessThan(LIMITS.shellChars + 200)
  })

  it('reports a shell timeout as an error', async () => {
    const { root } = await sandboxDir()
    const { run } = await toolbox(root, async () => ({ exitCode: null, output: 'partial', timedOut: true }))
    await expect(run('shell', { command: 'sleep' })).rejects.toThrow(`Timed out after ${LIMITS.shellTimeoutSeconds} seconds and was killed.\npartial`)
  })

  it('takes colour codes out of command output, and no other control codes', async () => {
    const { root } = await sandboxDir()
    const output = '\u001b[1m\u001b[38;5;46m RUN \u001b[0m v5\u001b[m\u001b[2K\u001b[1A array[1m] \u001b]0;title\u0007\n'
    const { run } = await toolbox(root, async () => ({ exitCode: 0, output, timedOut: false }))
    expect(await run('shell', { command: 'x' })).toBe('Exit code 0.\n RUN  v5\u001b[2K\u001b[1A array[1m] \u001b]0;title\u0007')
  })

  it('does not count colour codes towards the output cap', async () => {
    const { root } = await sandboxDir()
    const output = '\u001b[31mx\u001b[39m'.repeat(LIMITS.shellChars / 4)
    const { run } = await toolbox(root, async () => ({ exitCode: 0, output, timedOut: false }))
    expect(await run('shell', { command: 'x' })).toBe(`Exit code 0.\n${'x'.repeat(LIMITS.shellChars / 4)}`)
  })

  it('collects the start and the end of very long output, and says how much was dropped', () => {
    const whole = collectOutput(10)
    for (const chunk of ['01234', '56789abc', 'defghij']) whole.add(chunk)
    expect(whole.text()).toBe('0123456789abcdefghij')

    const long = collectOutput(10)
    for (const chunk of ['START56789', 'x'.repeat(1000), 'y', 'z'.repeat(6), 'END']) long.add(chunk)
    expect(long.text()).toBe('START56789\n[... 1000 characters were not kept ...]\nyzzzzzzEND')
  })

  it('capOutput leaves short text alone', () => {
    expect(capOutput('short', 100)).toBe('short')
  })
})

// ---------------------------------------------------------------------------------------------

describe('tool result preview', () => {
  const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`)

  it('shows a short result whole, without its blank lines', () => {
    expect(preview('Exit code 0.\r\n\r\n  done\n\n')).toBe('Exit code 0.\n  done')
    expect(preview(lines(1, 9).join('\n'))).toBe(lines(1, 9).join('\n'))
  })

  it('shows the start and the end of a long result, and says how much is not shown', () => {
    expect(preview(lines(1, 20).join('\n')).split('\n')).toEqual([...lines(1, 3), '[... 11 more lines ...]', ...lines(15, 20)])
  })

  it('cuts the middle out of a very long line, such as progress that rewrites itself', () => {
    const shown = preview(`START ${'10%\r'.repeat(500)}DONE`)
    expect(shown.length).toBeLessThan(400)
    expect(shown).toMatch(/^START 10%\\u000d.* \[line cut\] .*10%\\u000dDONE$/)
  })

  it('still makes control characters visible', () => {
    expect(preview('ok\u001b[2K')).toBe('ok\\u001b[2K')
  })
})

describe('interactive policy', () => {
  const policyWith = (answer: string) => {
    const printed: string[] = []
    const asked: string[] = []
    const policy = interactivePolicy(async (q) => (asked.push(q), answer), (t) => printed.push(t))
    return { policy, printed, asked }
  }

  it('lets read and search through without asking', async () => {
    const { policy, asked } = policyWith('n')
    expect(await policy(call('1', 'read', { path: 'a' }))).toEqual({ allow: true })
    expect(await policy(call('2', 'search', { pattern: 'a' }))).toEqual({ allow: true })
    expect(asked).toHaveLength(0)
  })

  it('shows the whole command and the diff before asking', async () => {
    const { policy, printed } = policyWith('y')
    expect(await policy(call('1', 'shell', { command: 'pnpm test; Remove-Item x' }))).toEqual({ allow: true })
    expect(printed[0]).toContain('pnpm test; Remove-Item x')
    expect(await policy(call('2', 'edit', { path: 'a.ts', old_string: 'old\nline', new_string: 'new' }))).toEqual({ allow: true })
    expect(printed[1]).toContain('Edit a.ts\n- old\n- line\n+ new')
  })

  it('refuses on anything but yes, and passes a typed reason on', async () => {
    expect(await policyWith('n').policy(call('1', 'shell', { command: 'x' }))).toMatchObject({ allow: false })
    expect(await policyWith('').policy(call('1', 'shell', { command: 'x' }))).toMatchObject({ allow: false })
    expect(await policyWith('use pnpm instead').policy(call('1', 'shell', { command: 'npm i' }))).toEqual({
      allow: false,
      reason: 'the owner refused this call and said: use pnpm instead',
    })
  })

  it('shows control characters instead of letting them rewrite the prompt', () => {
    expect(visible('echo ok\u001b[2K\rdel x')).toBe('echo ok\\u001b[2K\\u000ddel x')
    expect(describeCall(call('1', 'shell', { command: 'a\u001b[1A' }))).toContain('a\\u001b[1A')
  })
})

describe('guard', () => {
  const blocked = [
    'git push origin main',
    'git push origin HEAD:main',
    'git -C sub push origin refs/heads/master',
    'pnpm test; git push -u origin main',
    'git push --force origin topic',
    'git push --force-with-lease',
    'git push -uf origin topic',
    'git push origin +topic',
    'git.exe push origin main',
    'git commit --no-verify -m x',
    'Get-Content .env',
    'cat ".env"',
    'cat .env*',
    'type config\\.env.local',
    'Select-String KEY config/.env.local',
    'Get-Content $HOME\\.ssh\\config',
    'certutil -encode server.key out.txt',
  ]
  it.each(blocked)('blocks: %s', (command) => expect(guardCommand(command)).toBeTypeOf('string'))

  const passes = [
    'ls',
    'git push origin topic',
    'git push origin fix-main-menu',
    'git commit -m "push to main"',
    'Get-Content .env.example',
    'jq .key data.json',
    'Remove-Item -Recurse dist',
  ]
  it.each(passes)('leaves to approval: %s', (command) => expect(guardCommand(command)).toBeUndefined())

  it('knows secret names, in any case, and lets templates through', () => {
    for (const path of ['.env', 'a/.ENV', '.env.local', '.dev.vars', 'id_ed25519', 'certs\\server.pem', '.npmrc', 'home/.aws/credentials']) {
      expect(isSecretPath(path), path).toBe(true)
    }
    for (const path of ['.env.example', '.env.sample', 'src/env.ts', 'keys.ts', '.github/workflows/ci.yml']) {
      expect(isSecretPath(path), path).toBe(false)
    }
  })

  it('removes the provider keys from a command environment, whatever their case', () => {
    const env = withoutProviderKeys({ PATH: 'p', AI_GATEWAY_API_KEY: 'a', Anthropic_Api_Key: 'b', OPENAI_API_KEY: 'c', OpenAI_Compatible_Api_Key: 'd', Spark_Vllm_Api_Key: 'e', SPARK_HOME: 's', OTHER: 'o' })
    expect(env).toEqual({ PATH: 'p', SPARK_HOME: 's', OTHER: 'o' })
    for (const name of HIDDEN_ENV) expect(env[name]).toBeUndefined()
  })

  it('makes both policies refuse a blocked command, without asking and even when allowlisted', async () => {
    const asked: string[] = []
    const interactive = interactivePolicy(async (q) => (asked.push(q), 'y'), () => undefined)
    expect(await interactive(call('1', 'shell', { command: 'git push --force' }))).toEqual({ allow: false, reason: 'force pushes are blocked.' })
    expect(asked).toHaveLength(0)
    const headless = worktreePolicy(['git push origin main'])
    expect(await headless(call('1', 'shell', { command: 'git push origin main' }))).toMatchObject({ allow: false, reason: expect.stringContaining('main branch') })
  })
})

describe('worktree policy', () => {
  it('allows the file tools and refuses shell', async () => {
    const policy = worktreePolicy()
    for (const name of ['read', 'search', 'edit']) expect(await policy(call('1', name))).toEqual({ allow: true })
    expect(await policy(call('1', 'shell', { command: 'pnpm test' }))).toMatchObject({ allow: false })
    expect(await policy(call('1', 'something-else'))).toMatchObject({ allow: false })
  })

  it('allows only exact matches from the allowlist', async () => {
    const policy = worktreePolicy(['pnpm test'])
    expect(await policy(call('1', 'shell', { command: 'pnpm test' }))).toEqual({ allow: true })
    for (const command of ['pnpm test; del x', 'pnpm test ', 'PNPM TEST', 'pnpm  test', 'pnpm test -- --x']) {
      expect(await policy(call('1', 'shell', { command }))).toMatchObject({ allow: false })
    }
  })
})

describe('headless', () => {
  async function worktree() {
    const { root } = await sandboxDir()
    await writeFile(join(root, '.git'), 'gitdir: C:/somewhere/.git/worktrees/x\n')
    return root
  }
  const newRunsDir = async () => join((await sandboxDir()).base, 'runs')
  async function headless(steps: Step[], over: { cwd?: string; maxSteps?: number; maxCost?: number; allowShell?: string[]; controller?: AbortController; prompt?: string } = {}) {
    const lines: string[] = []
    const shellRan: string[] = []
    const controller = over.controller ?? new AbortController()
    const code = await runHeadless({
      prompt: over.prompt ?? 'do the thing',
      cwd: over.cwd ?? (await worktree()),
      runsDir: await newRunsDir(),
      model: fakeModel(steps),
      writeLine: (l) => lines.push(l),
      signal: controller.signal,
      maxSteps: over.maxSteps,
      maxCost: over.maxCost,
      allowShell: over.allowShell,
      shell: async (command) => (shellRan.push(command), { exitCode: 0, output: 'ran', timedOut: false }),
    })
    return { code, lines, events: lines.map((l) => untimed(JSON.parse(l))), shellRan }
  }

  /** Checks the timestamp every line must carry, then drops it so tests can compare the rest exactly. */
  function untimed({ time, ...event }: any) {
    expect(new Date(time).toISOString()).toBe(time)
    return event
  }

  it('puts the time on every line, so the gap before a line is how long it took', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00.000Z') })
    try {
      const lines: any[] = []
      const inner = fakeModel([{ text: 'hello' }])
      const slow: Model = {
        id: inner.id,
        async *stream(request) {
          vi.setSystemTime(new Date('2026-01-01T00:01:30.000Z'))
          yield* inner.stream(request)
        },
      }
      await runHeadless({ prompt: 'hi', cwd: await worktree(), runsDir: await newRunsDir(), model: slow, writeLine: (l) => lines.push(JSON.parse(l)), signal: new AbortController().signal })
      expect(lines.map((l) => [l.type, l.time])).toEqual([
        ['start', '2026-01-01T00:00:00.000Z'],
        ['text', '2026-01-01T00:01:30.000Z'],
        ['usage', '2026-01-01T00:01:30.000Z'],
        ['stop', '2026-01-01T00:01:30.000Z'],
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells a linked worktree from a main checkout', async () => {
    const { root } = await sandboxDir()
    expect(await isLinkedWorktree(root)).toBe(false)
    await mkdir(join(root, '.git'))
    expect(await isLinkedWorktree(root)).toBe(false)
    expect(await isLinkedWorktree(await worktree())).toBe(true)
  })

  it('refuses to start outside a linked worktree, without calling the model', async () => {
    const { root } = await sandboxDir()
    await mkdir(join(root, '.git'))
    const r = await headless([], { cwd: root })
    expect(r.code).toBe(EXIT_CODES.error)
    expect(r.events).toHaveLength(1)
    expect(r.events[0]).toMatchObject({ type: 'stop', reason: 'error' })
    expect(r.events[0].error).toContain('not a linked git worktree')
  })

  it('edits a file, refuses shell, and writes one JSON object per line ending with stop', async () => {
    const cwd = await worktree()
    const r = await headless(
      [
        { text: 'Editing.', calls: [call('a', 'edit', { path: 'src/a.ts', old_string: 'beta = 2', new_string: 'beta = 3' }), call('b', 'shell', { command: 'pnpm test' })] },
        { text: 'Changed beta.' },
      ],
      { cwd },
    )
    expect(r.code).toBe(0)
    expect(await readFile(join(cwd, 'src', 'a.ts'), 'utf8')).toContain('beta = 3')
    expect(r.lines.every((l) => !l.includes('\n'))).toBe(true)
    expect(r.events.map((e) => e.type)).toEqual(['start', 'text', 'usage', 'tool-call', 'tool-result', 'tool-call', 'tool-result', 'text', 'usage', 'stop'])
    expect(r.events[0]).toMatchObject({ type: 'start', model: 'fake:model', cwd, allowShell: [] })
    expect(r.events[4]).toMatchObject({ id: 'a', status: 'ok' })
    expect(r.events[6]).toMatchObject({ id: 'b', status: 'refused' })
    expect(r.events.at(-1)).toEqual({ type: 'stop', reason: 'done', run: expect.any(String), knownCost: 0, stepsWithoutCost: 2 })
    expect(r.shellRan).toEqual([])
  })

  it('runs an allowlisted command and nothing else', async () => {
    const r = await headless(
      [{ calls: [call('a', 'shell', { command: 'pnpm test' }), call('b', 'shell', { command: 'pnpm test; pnpm build' })] }, { text: 'ok' }],
      { allowShell: ['pnpm test'] },
    )
    expect(r.shellRan).toEqual(['pnpm test'])
    expect(r.events.filter((e) => e.type === 'tool-result').map((e) => e.status)).toEqual(['ok', 'refused'])
  })

  it('uses a distinct exit code for each stop reason', async () => {
    const again: Step = { calls: [call('a', 'read', { path: 'src/a.ts' })] }
    const cap = await headless([again, again, again], { maxSteps: 2 })
    expect([cap.code, cap.events.at(-1)]).toEqual([EXIT_CODES['turn-cap'], { type: 'stop', reason: 'turn-cap', run: expect.any(String), knownCost: 0, stepsWithoutCost: 2 }])

    const failed = await headless([{ throws: new Error('no credit') }])
    expect([failed.code, failed.events.at(-1)]).toEqual([EXIT_CODES.error, { type: 'stop', reason: 'error', error: 'no credit', run: expect.any(String), knownCost: 0, stepsWithoutCost: 1 }])

    const controller = new AbortController()
    controller.abort()
    const aborted = await headless([{ text: 'x' }], { controller })
    expect([aborted.code, aborted.events.at(-1)]).toEqual([EXIT_CODES.aborted, { type: 'stop', reason: 'aborted', run: expect.any(String), knownCost: 0, stepsWithoutCost: 0 }])

    const spent = await headless([{ ...again, cost: 0.3 }, { ...again, cost: 0.3 }, again], { maxCost: 0.5 })
    expect(spent.events[0]).toMatchObject({ type: 'start', maxCost: 0.5 })
    expect([spent.code, spent.events.at(-1)]).toEqual([EXIT_CODES['cost-limit'], { type: 'stop', reason: 'cost-limit', run: expect.any(String), knownCost: 0.6, stepsWithoutCost: 0 }])

    const empty = await headless([], { prompt: '  ' })
    expect(empty.code).toBe(EXIT_CODES.error)
    expect(new Set(Object.values(EXIT_CODES)).size).toBe(5)
  })

  it('takes only a positive number as a cost limit', () => {
    expect(parseMaxCost('0.5')).toBe(0.5)
    for (const bad of ['0', '-1', '', ' ', 'abc', '$5', '1,5', 'NaN', 'Infinity']) expect(() => parseMaxCost(bad)).toThrow(/positive number/)
  })
})

describe('resuming a headless run', () => {
  const read: Step = { text: 'Looking.', calls: [call('a', 'read', { path: 'src/a.ts' }), call('b', 'shell', { command: 'pnpm test' })] }

  async function setup() {
    const { base, root } = await sandboxDir()
    await writeFile(join(root, '.git'), 'gitdir: C:/somewhere/.git/worktrees/x\n')
    const runsDir = join(base, 'runs')
    const run = async (steps: Step[], prompt: string, over: Partial<Parameters<typeof runHeadless>[0]> = {}) => {
      const lines: any[] = []
      const model = fakeModel(steps)
      const code = await runHeadless({
        prompt,
        cwd: root,
        runsDir,
        model,
        writeLine: (l) => lines.push(JSON.parse(l)),
        signal: new AbortController().signal,
        shell: async () => ({ exitCode: 0, output: 'ran', timedOut: false }),
        ...over,
      })
      return { code, lines, start: lines[0], stop: lines.at(-1), requests: model.requests }
    }
    return { root, runsDir, run }
  }

  it('saves runs in the home folder, not in the repo', () => {
    expect(RUNS_DIR.startsWith(homedir())).toBe(true)
    expect(RUNS_DIR.startsWith(process.cwd())).toBe(false)
  })

  it('saves the whole history and reports the run id on the start and stop lines', async () => {
    const { root, runsDir, run } = await setup()
    const first = await run([read, { text: 'Done.' }], 'do it')
    expect(first.start.run).toMatch(/^\d{8}-\d{6}-[0-9a-f]{8}$/)
    expect(first.stop.run).toBe(first.start.run)
    const saved = await loadRun(runsDir, first.start.run)
    expect(saved).toMatchObject({ id: first.start.run, model: 'fake:model', cwd: root })
    expect(saved.history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(saved.history.slice(0, 3)).toEqual(first.requests[1])
    expect(await readdir(runsDir)).toEqual([`${first.start.run}.json`]) // no temporary file left behind
  })

  it('carries on with the feedback as the next user message, in the same worktree, more than once', async () => {
    const { root, runsDir, run } = await setup()
    const { start: { run: id } } = await run([read, { text: 'Done.' }], 'do it')
    const before = (await loadRun(runsDir, id)).history

    const edit: Step = { calls: [call('c', 'edit', { path: 'src/a.ts', old_string: 'beta = 2', new_string: 'beta = 3' })] }
    // Another directory is passed on purpose: the run's own worktree wins.
    const second = await run([edit, { text: 'Fixed.' }], 'a test failed', { cwd: tmpdir(), resume: await loadRun(runsDir, id) })
    expect(second.code).toBe(0)
    expect(second.start).toMatchObject({ run: id, resumed: true, cwd: root })
    expect(second.requests[0]).toEqual([...before, { role: 'user', content: 'a test failed' }])
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toContain('beta = 3')

    const third = await run([{ text: 'Sure.' }], 'and now this', { resume: await loadRun(runsDir, id) })
    expect(third.requests[0].filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['do it', 'a test failed', 'and now this'])
    expectValid((await loadRun(runsDir, id)).history)
  })

  it('can resume a run however it ended, with one result for every tool call', async () => {
    const { runsDir, run } = await setup()
    const between = new AbortController()
    const midStep = new AbortController()
    const ended = {
      done: await run([read, { text: 'Done.' }], 'go'),
      'turn-cap': await run([read], 'go', { maxSteps: 1 }),
      'cost-limit': await run([{ ...read, cost: 1 }], 'go', { maxCost: 1 }),
      error: await run([read, { throws: new Error('overloaded') }], 'go'),
      // Aborted while the first of the step's two calls runs, so the second never does.
      aborted: await run([{ calls: [call('a', 'shell', { command: 'x' }), call('b', 'shell', { command: 'x' })] }], 'go', {
        signal: between.signal,
        allowShell: ['x'],
        shell: async () => (between.abort(), { exitCode: 0, output: 'ran', timedOut: false }),
      }),
    }
    for (const [reason, first] of Object.entries(ended)) {
      expect(first.stop).toMatchObject({ reason, run: first.start.run })
      const next = await run([{ text: 'ok' }], 'carry on', { resume: await loadRun(runsDir, first.start.run) })
      expect(next.code).toBe(0)
      expect(next.requests[0].at(-1)).toEqual({ role: 'user', content: 'carry on' })
      expectValid(next.requests[0])
      expect(next.requests[0].some((m) => m.role === 'tool')).toBe(true)
    }

    // Aborted part-way through the very first step: only the prompt is left, and that can be resumed too.
    const pending = run([{ text: 'Let me', hangUntilAbort: true }], 'go', { signal: midStep.signal })
    setTimeout(() => midStep.abort(), 5)
    const cut = await pending
    const next = await run([{ text: 'ok' }], 'carry on', { resume: await loadRun(runsDir, cut.stop.run) })
    expect(next.requests[0]).toEqual([...user('go'), ...user('carry on')])
  })

  it('does not carry over the shell allowlist', async () => {
    const { runsDir, run } = await setup()
    const first = await run([read, { text: 'ok' }], 'go', { allowShell: ['pnpm test'] })
    const statuses = (r: typeof first) => r.lines.filter((l) => l.type === 'tool-result' && l.name === 'shell').map((l) => l.status)
    expect(statuses(first)).toEqual(['ok'])
    expect(await readFile(join(runsDir, `${first.start.run}.json`), 'utf8')).not.toContain('allowShell')

    const second = await run([read, { text: 'ok' }], 'again', { resume: await loadRun(runsDir, first.start.run) })
    expect(second.start.allowShell).toEqual([])
    expect(statuses(second)).toEqual(['refused'])
    const third = await run([read, { text: 'ok' }], 'again', { resume: await loadRun(runsDir, first.start.run), allowShell: ['pnpm test'] })
    expect(statuses(third)).toEqual(['ok'])
  })

  it('refuses without calling the model when the worktree is gone or no feedback is given', async () => {
    const { root, runsDir, run } = await setup()
    const first = await run([{ text: 'Done.' }], 'go')
    const resume = await loadRun(runsDir, first.start.run)

    const silent = await run([], ' ', { resume })
    expect(silent.lines).toMatchObject([{ type: 'stop', reason: 'error', error: expect.stringContaining('No feedback') }])

    await rm(root, { recursive: true })
    const gone = await run([], 'more', { resume })
    expect(gone.code).toBe(EXIT_CODES.error)
    expect(gone.lines).toMatchObject([{ type: 'stop', reason: 'error', error: expect.stringContaining('no longer exists') }])
    expect([...silent.requests, ...gone.requests]).toEqual([])
    expect(await loadRun(runsDir, resume.id)).toEqual(resume) // what was saved is untouched
  })

  it('says what is wrong with a missing or damaged run', async () => {
    const { runsDir, run } = await setup()
    const { start: { run: id } } = await run([read, { text: 'Done.' }], 'go')
    const file = join(runsDir, `${id}.json`)
    const good = JSON.parse(await readFile(file, 'utf8'))

    await expect(loadRun(runsDir, newRunId())).rejects.toThrow(/There is no saved run/)
    for (const id of ['', '../secret', `../runs/${good.id}`, good.id + '.json']) await expect(loadRun(runsDir, id)).rejects.toThrow(/is not a run id/)

    const [prompt, assistant, tool, last] = good.history
    const damaged: [string, unknown, RegExp][] = [
      ['cut short', JSON.stringify(good).slice(0, 80), /not valid JSON/],
      ['an unknown version', { ...good, version: 99 }, /version/],
      ['no worktree', { ...good, cwd: undefined }, /cwd/],
      ['another run', { ...good, id: newRunId() }, /it holds run/],
      ['no messages', { ...good, history: [] }, /history/],
      ['a bad role', { ...good, history: [{ role: 'system', content: 'x' }] }, /history\.0/],
      ['no prompt', { ...good, history: [last] }, /start with a user message/],
      ['a missing result', { ...good, history: [prompt, assistant, { ...tool, content: tool.content.slice(1) }, last] }, /"a" has no result/],
      ['a missing last result', { ...good, history: [prompt, assistant] }, /"a" has no result/],
      ['a repeated result', { ...good, history: [prompt, assistant, tool, tool, last] }, /without an open call/],
    ]
    for (const [name, content, why] of damaged) {
      await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content))
      const failure = await loadRun(runsDir, id).then(() => undefined, (e: Error) => e.message)
      expect(failure, name).toMatch(/is damaged and cannot be resumed/)
      expect(failure, name).toMatch(why)
    }
  })

  it('fails before calling the model when the run cannot be saved', async () => {
    const { runsDir, run } = await setup()
    await writeFile(runsDir, 'a file where the folder should be')
    const r = await run([], 'go')
    expect(r.lines).toMatchObject([{ type: 'stop', reason: 'error' }])
    expect(r.requests).toEqual([])
  })

  it('warns, and leaves the run id off the stop line, when only the last save fails', async () => {
    const { runsDir, run } = await setup()
    const breakSaving = async () => {
      await rm(runsDir, { recursive: true })
      await writeFile(runsDir, 'in the way')
      return { exitCode: 0, output: 'ran', timedOut: false }
    }
    const r = await run([{ calls: [call('a', 'shell', { command: 'x' })] }, { text: 'Done.' }], 'go', { allowShell: ['x'], shell: breakSaving })
    expect(r.code).toBe(0)
    expect(r.lines.at(-2)).toMatchObject({ type: 'warning', message: expect.stringContaining('could not be saved') })
    expect(r.stop).toMatchObject({ reason: 'done' })
    expect(r.stop).not.toHaveProperty('run')
  })
})

describe('system prompt', () => {
  it('states the directory, the shell and the approval rules for each mode', () => {
    const interactive = buildSystemPrompt({ cwd: 'C:\\repo', mode: 'interactive' })
    expect(interactive).toContain('Working directory: C:\\repo')
    expect(interactive).toContain('PowerShell')
    expect(interactive).toContain('shown to the owner first')
    const headless = buildSystemPrompt({ cwd: 'C:\\wt', mode: 'headless' })
    expect(headless).toContain('Every shell command is refused in this run')
    expect(buildSystemPrompt({ cwd: 'C:\\wt', mode: 'headless', allowedShell: ['pnpm test'] })).toContain('`pnpm test`')
  })
})
