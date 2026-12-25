import { anthropic } from '@ai-sdk/anthropic'
import { openai } from '@ai-sdk/openai'
import { gateway, streamText, tool, type LanguageModel, type ModelMessage } from 'ai'
import type { Message, Model, ModelEvent, Usage } from './types'

/**
 * The only file that imports the AI SDK. It is used as a provider layer and nothing more:
 * tools are declared without `execute`, so the SDK makes one model call and stops, and our
 * loop decides what runs. Anything provider-specific belongs here, not in `loop.ts`.
 */

/** Read by `resolveSetting` when no `--model` flag is given. */
export const MODEL_ENV = 'HARNESS_MODEL'
/** `gateway` is the Vercel AI Gateway, which ships inside the `ai` package. Its model ids look like "vendor/model". */
export const PROVIDERS = ['gateway', 'anthropic', 'openai'] as const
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

// API keys are read by the provider packages themselves from AI_GATEWAY_API_KEY,
// ANTHROPIC_API_KEY and OPENAI_API_KEY. This file never reads, prints or logs them.
function languageModel(setting: string): LanguageModel {
  const { provider, modelId } = parseSetting(setting)
  if (provider === 'anthropic') return anthropic(modelId)
  if (provider === 'openai') return openai(modelId)
  return gateway(modelId)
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
