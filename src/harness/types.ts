import type { ZodType } from 'zod'

/**
 * The harness's own contracts. Nothing in this file knows about a provider SDK, a terminal or a human.
 * `model.ts` is the only file that imports the AI SDK; everything else depends on these types.
 */

/** How one tool call ended. Every call gets exactly one of these. */
export type ResultStatus = 'ok' | 'error' | 'refused' | 'interrupted'

export interface ToolResultPart {
  type: 'tool-result'
  toolCallId: string
  toolName: string
  output: { type: 'text'; value: string } | { type: 'error-text'; value: string }
}

/**
 * Conversation history. Assistant messages are the provider's own and are appended untouched,
 * so reasoning blocks round-trip; the loop only ever builds user and tool messages.
 */
export type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: unknown }
  | { role: 'tool'; content: ToolResultPart[] }

export interface Usage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  /** Input tokens read from the provider's prompt cache. Already counted in `inputTokens`. */
  cachedInputTokens?: number
  /** Output tokens spent on reasoning the transcript does not show. Already counted in `outputTokens`. Only the amount is kept, never the text. */
  reasoningTokens?: number
  /** Why the model ended this step, for example `stop`, `tool-calls` or `length`. */
  finishReason?: string
  /** The model that served this step, as the provider reports it. With a router such as `gateway:vercel/auto` it differs from the setting and can change from step to step. */
  model?: string
  /** The upstream provider that served this step, when a gateway reports one. */
  provider?: string
  /** The gateway's id for this step, for looking the request up afterwards. */
  generationId?: string
  /** What the gateway says this step cost, in US dollars. */
  cost?: number
}

export interface ToolCall {
  id: string
  name: string
  input: unknown
}

/** What the model is told about a tool. */
export interface ToolDefinition {
  name: string
  description: string
  schema: ZodType
}

export interface ToolContext {
  signal: AbortSignal
}

/** A tool the loop can run. `run` returns text for the model, or throws with a message for the model. */
export interface Tool extends ToolDefinition {
  run(input: any, ctx: ToolContext): Promise<string>
}

export type ModelEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; call: ToolCall }
  /** Last event of a step: the assistant messages to append to the history, and the step's token usage. */
  | { type: 'finish'; messages: Message[]; usage: Usage }

export interface ModelRequest {
  system: string
  messages: Message[]
  tools: ToolDefinition[]
  signal: AbortSignal
}

/** One model step: no tool execution, no looping. On abort it may throw or end without `finish`. */
export interface Model {
  readonly id: string
  stream(request: ModelRequest): AsyncIterable<ModelEvent>
}

export type Decision = { allow: true } | { allow: false; reason: string }

/** Given a tool call, allow it or refuse it with a reason. The reason goes back to the model. */
export type ApprovalPolicy = (call: ToolCall) => Promise<Decision> | Decision

export type HarnessEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; id: string; name: string; input: unknown }
  | { type: 'tool-result'; id: string; name: string; status: ResultStatus; output: string }
  | { type: 'usage'; usage: Usage }
  /** Something the caller asked for cannot be done, for example a cost limit when the provider reports no cost. */
  | { type: 'warning'; message: string }

/** Where the loop reports what happens. The terminal prints these; the headless caller writes JSON lines. */
export type Sink = (event: HarnessEvent) => void

export type StopReason = 'done' | 'turn-cap' | 'cost-limit' | 'aborted' | 'error'

/** What a turn cost, as far as anyone reported it. The real total is higher when `stepsWithoutCost` is not 0. */
export interface Spend {
  /** The sum of the costs the steps reported, in US dollars. */
  knownCost: number
  /** Model steps that were started but reported no cost, including ones cut short by an abort or an error. */
  stepsWithoutCost: number
}
