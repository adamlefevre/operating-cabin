import { anthropic } from '@ai-sdk/anthropic'
import { openai } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { gateway, streamText, tool, type LanguageModel, type LanguageModelUsage, type ModelMessage } from 'ai'
import type { Message, Model, ModelEvent, Usage } from './types'

/**
 * The only file that imports the AI SDK. It is used as a provider layer and nothing more:
 * tools are declared without `execute`, so the SDK makes one model call and stops, and our
 * loop decides what runs. Anything provider-specific belongs here, not in `loop.ts`.
 */

/** Read by `resolveSetting` when no `--model` flag is given. */
export const MODEL_ENV = 'HARNESS_MODEL'
/**
 * `gateway` is the Vercel AI Gateway, which ships inside the `ai` package. Its model ids look like "vendor/model".
 * `openai-compatible` is a server the owner names, reached over Chat Completions; `openai` uses the Responses API.
 */
export const PROVIDERS = ['gateway', 'anthropic', 'openai', 'openai-compatible'] as const
export type Provider = (typeof PROVIDERS)[number]

export function parseSetting(setting: string): { provider: Provider; modelId: string } {
  // Split on the first colon only, so a model id may itself contain colons.
  const at = setting.indexOf(':')
  const provider = setting.slice(0, at) as Provider
  const modelId = setting.slice(at + 1)
  if (at < 1 || !modelId || !PROVIDERS.includes(provider)) {
    throw new Error(`Model setting "${setting}" must look like provider:model, where provider is one of ${PROVIDERS.join(', ')}.`)
  }
  return { provider, modelId }
}

/** The model setting comes from the `--model` flag, else from HARNESS_MODEL. There is no built-in default. */
export function resolveSetting(flag: string | undefined, env: Record<string, string | undefined> = process.env): string {
  const setting = flag ?? env[MODEL_ENV]
  if (!setting) {
    throw new Error(
      `No model chosen. Pass --model provider:model or set ${MODEL_ENV}, for example ${MODEL_ENV}=gateway:<vendor>/<model>. ` +
        `Providers: ${PROVIDERS.join(', ')}.`,
    )
  }
  parseSetting(setting)
  return setting
}

// The other provider packages read their own keys, from AI_GATEWAY_API_KEY, ANTHROPIC_API_KEY and
// OPENAI_API_KEY. The openai-compatible package reads nothing from the environment, so its address
// and key are handed over below. This file never prints or logs a key.
function languageModel(setting: string): LanguageModel {
  const { provider, modelId } = parseSetting(setting)
  if (provider === 'anthropic') return anthropic(modelId)
  if (provider === 'openai') return openai(modelId)
  if (provider === 'openai-compatible') return openaiCompatible(modelId)
  return gateway(modelId)
}

/** Never falls back to OPENAI_API_KEY or OPENAI_BASE_URL: a key meant for one server must not reach another. */
function openaiCompatible(modelId: string): LanguageModel {
  const baseURL = process.env.OPENAI_COMPATIBLE_BASE_URL?.trim()
  if (!baseURL) {
    throw new Error('The openai-compatible provider needs the address of its server. Set OPENAI_COMPATIBLE_BASE_URL, for example http://localhost:8000/v1.')
  }
  // Bad values are caught here, and not repeated, because `fetch` would quote them in its error.
  const url = URL.canParse(baseURL) ? new URL(baseURL) : undefined
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new Error('OPENAI_COMPATIBLE_BASE_URL must be an http:// or https:// address with no user name or password in it.')
  }
  // Optional: with no key, requests carry no Authorization header.
  const apiKey = process.env.OPENAI_COMPATIBLE_API_KEY?.trim() || undefined
  if (apiKey && !/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new Error('OPENAI_COMPATIBLE_API_KEY has a space, line break or other character that a key cannot contain.')
  }
  // Without `includeUsage` the server is not asked for token counts.
  return createOpenAICompatible({ name: 'openai-compatible', baseURL, apiKey, includeUsage: true })(modelId)
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/**
 * Which model and provider served a step. The AI Gateway reports this in its response metadata;
 * a router such as `vercel/auto` picks a model per request, so the setting alone does not say.
 * Direct providers send no gateway metadata, and only the response's model id is kept.
 * Absent fields are left out, so the usage event stays the same shape as before for them.
 */
function served(responseModel: string | undefined, gatewayMeta: unknown): Partial<Usage> {
  const meta = (gatewayMeta ?? {}) as Record<string, any>
  const routing = (meta.routing ?? {}) as Record<string, any>
  const attempts: any[] = Array.isArray(routing.modelAttempts) ? routing.modelAttempts : []
  const model = text(attempts.find((a) => a?.success)?.canonicalSlug) ?? text(routing.canonicalSlug) ?? text(responseModel)
  const provider = text(routing.finalProvider) ?? text(routing.resolvedProvider)
  const generationId = text(meta.generationId)
  const cost = Number(meta.cost)
  return {
    ...(model && { model }),
    ...(provider && { provider }),
    ...(generationId && { generationId }),
    ...(meta.cost != null && meta.cost !== '' && Number.isFinite(cost) && { cost }),
  }
}

/** Whether a provider's own usage object has a number under a matching name, at any depth. */
function hasCount(raw: unknown, name: RegExp): boolean {
  if (typeof raw !== 'object' || raw === null) return false
  return Object.entries(raw).some(([key, value]) => (typeof value === 'number' ? name.test(key) : hasCount(value, name)))
}

/**
 * Where a step's tokens went and why it ended, leaving out what the provider did not report.
 * The SDK's provider packages turn some missing counts into 0, so a zero is kept only when
 * the provider's own usage object has that count. The SDK likewise says `other` when it was
 * given no finish reason, so that is kept only with the provider's own wording behind it.
 */
function explained(part: { usage: LanguageModelUsage; finishReason: string; rawFinishReason?: string }): Partial<Usage> {
  const { inputTokenDetails, outputTokenDetails, raw } = part.usage
  const cached = inputTokenDetails.cacheReadTokens
  const reasoning = outputTokenDetails.reasoningTokens
  return {
    ...((cached || (cached === 0 && hasCount(raw, /cached|cache_?read|cache_?hit/i))) && { cachedInputTokens: cached }),
    ...((reasoning || (reasoning === 0 && hasCount(raw, /reasoning|thinking|thoughts/i))) && { reasoningTokens: reasoning }),
    ...((part.finishReason !== 'other' || part.rawFinishReason) && { finishReason: part.finishReason }),
  }
}

export function createModel(setting: string): Model {
  return adaptModel(setting, languageModel(setting))
}

/** Wraps any AI SDK language model in our interface. Separate from `createModel` so tests can pass the SDK's mock. */
export function adaptModel(id: string, model: LanguageModel): Model {
  return {
    id,
    async *stream({ system, messages, tools, signal }): AsyncGenerator<ModelEvent> {
      const result = streamText({
        model,
        instructions: system,
        messages: messages as ModelMessage[],
        tools: Object.fromEntries(tools.map((t) => [t.name, tool({ description: t.description, inputSchema: t.schema })])),
        abortSignal: signal,
        onError: () => {}, // errors are rethrown below; the SDK's default would also print them
      })

      let usage: Usage = {}
      for await (const part of result.stream) {
        if (part.type === 'text-delta') yield { type: 'text', text: part.text }
        else if (part.type === 'tool-call') yield { type: 'tool-call', call: { id: part.toolCallId, name: part.toolName, input: part.input } }
        else if (part.type === 'finish-step') {
          usage = {
            inputTokens: part.usage.inputTokens,
            outputTokens: part.usage.outputTokens,
            totalTokens: part.usage.totalTokens,
            ...explained(part),
            ...served(part.response.modelId, part.providerMetadata?.gateway),
          }
        } else if (part.type === 'error') throw part.error
      }
      if (signal.aborted) return

      // The provider's own assistant messages, untouched. Tool messages are left out because
      // the loop answers every call itself, including ones the SDK judged invalid.
      const response = await result.response
      const assistant = response.messages.filter((m) => m.role === 'assistant') as Message[]
      yield { type: 'finish', messages: assistant, usage }
    },
  }
}
