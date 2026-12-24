import type {
  ApprovalPolicy, Message, Model, ResultStatus, Sink, StopReason, Tool, ToolCall, ToolResultPart, Usage,
} from './types'

export const DEFAULT_MAX_STEPS = 25

export interface TurnOptions {
  model: Model
  system: string
  tools: Tool[]
  approve: ApprovalPolicy
  sink: Sink
  signal: AbortSignal
  /** The conversation so far, ending with the new user message. Not mutated. */
  history: Message[]
  maxSteps?: number
}

export interface TurnResult {
  /** Always valid to send back to a model: every tool call in it has exactly one result. */
  history: Message[]
  stop: StopReason
  error?: string
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * One turn of the agent loop: ask the model, run the tools it asks for, give it the results,
 * and repeat until a step asks for no tools. Knows nothing about terminals or humans.
 */
export async function runTurn(opts: TurnOptions): Promise<TurnResult> {
  const { model, system, tools, approve, sink, signal } = opts
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS
  const history = [...opts.history]

  for (let step = 0; step < maxSteps; step++) {
    if (signal.aborted) return { history, stop: 'aborted' }

    // 1. One model step. Nothing is appended until the step finishes, so an abort or an
    //    error part-way through leaves no partial assistant message behind.
    const calls: ToolCall[] = []
    let finished: { messages: Message[]; usage: Usage } | undefined
    try {
      for await (const event of model.stream({ system, messages: history, tools, signal })) {
        if (event.type === 'text') sink({ type: 'text', text: event.text })
        else if (event.type === 'tool-call') calls.push(event.call)
        else finished = event
      }
    } catch (e) {
      if (signal.aborted) return { history, stop: 'aborted' }
      return { history, stop: 'error', error: message(e) }
    }
    if (signal.aborted) return { history, stop: 'aborted' }
    if (!finished) return { history, stop: 'error', error: 'The model stream ended without finishing the step.' }

    history.push(...finished.messages)
    sink({ type: 'usage', usage: finished.usage })
    if (calls.length === 0) return { history, stop: 'done' }

    // 2. Run every call the step asked for. Each one gets exactly one result, whatever happens.
    const results: ToolResultPart[] = []
    for (const call of calls) {
      sink({ type: 'tool-call', id: call.id, name: call.name, input: call.input })
      const { status, output } = await runCall(call, tools, approve, signal)
      sink({ type: 'tool-result', id: call.id, name: call.name, status, output })
      results.push({
        type: 'tool-result',
        toolCallId: call.id,
        toolName: call.name,
        output: status === 'ok' ? { type: 'text', value: output } : { type: 'error-text', value: output },
      })
    }
    history.push({ role: 'tool', content: results })
    if (signal.aborted) return { history, stop: 'aborted' }
  }
  return { history, stop: 'turn-cap' }
}

async function runCall(
  call: ToolCall,
  tools: Tool[],
  approve: ApprovalPolicy,
  signal: AbortSignal,
): Promise<{ status: ResultStatus; output: string }> {
  const interrupted = { status: 'interrupted', output: 'Interrupted before this call ran. Nothing was changed by it.' } as const
  if (signal.aborted) return interrupted

  const tool = tools.find((t) => t.name === call.name)
  if (!tool) {
    return { status: 'error', output: `Unknown tool "${call.name}". Available tools: ${tools.map((t) => t.name).join(', ')}.` }
  }
  const parsed = tool.schema.safeParse(call.input)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')
    return { status: 'error', output: `Invalid input for ${call.name}. ${issues}` }
  }

  try {
    const decision = await approve({ ...call, input: parsed.data })
    if (signal.aborted) return interrupted
    if (!decision.allow) return { status: 'refused', output: `Refused: ${decision.reason}` }
  } catch (e) {
    if (signal.aborted) return interrupted
    return { status: 'refused', output: `Refused: the approval check failed (${message(e)}).` }
  }

  try {
    return { status: 'ok', output: await tool.run(parsed.data, { signal }) }
  } catch (e) {
    if (signal.aborted) return { status: 'interrupted', output: `Interrupted while running. ${message(e)}` }
    return { status: 'error', output: message(e) }
  }
}
