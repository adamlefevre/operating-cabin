import { createInterface } from 'node:readline/promises'
import { runTurn } from './loop'
import { describeCall, interactivePolicy, visible } from './permissions'
import { buildSystemPrompt } from './prompt'
import { createTools } from './tools'
import type { Message, Model, Sink } from './types'

/** The interactive front end. All terminal code lives here and in `permissions.ts`. */

const summarise = (name: string, input: unknown) => {
  const i = input as Record<string, unknown>
  if (name === 'read') return `read ${i.path}${i.start_line ? ` from line ${i.start_line}` : ''}`
  if (name === 'search') return `search /${i.pattern}/${i.path ? ` in ${i.path}` : ''}`
  if (name === 'edit') return `edit ${i.path}`
  if (name === 'shell') return `shell: ${i.command}`
  return name
}

const PREVIEW = { firstLines: 3, lastLines: 6, lineStart: 200, lineEnd: 100 }

/**
 * What the owner sees of a tool result; the model gets all of it. Keeps the end as well as the start,
 * because a command's outcome, such as a test count, comes last. Blank lines are left out.
 */
export function preview(output: string): string {
  const { firstLines, lastLines, lineStart, lineEnd } = PREVIEW
  const lines = visible(output)
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => (line.length > lineStart + lineEnd ? `${line.slice(0, lineStart)} [line cut] ${line.slice(-lineEnd)}` : line))
  const hidden = lines.length - firstLines - lastLines
  if (hidden <= 0) return lines.join('\n')
  return [...lines.slice(0, firstLines), `[... ${hidden} more lines ...]`, ...lines.slice(-lastLines)].join('\n')
}

export async function runInteractive(opts: { model: Model; cwd: string; maxSteps?: number }): Promise<void> {
  const out = (text: string) => void process.stdout.write(text)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  let turn: AbortController | undefined // set while a turn is running
  let closed = false
  rl.on('close', () => (closed = true))

  // Ctrl+C: during a turn it aborts the turn; at the prompt it exits.
  rl.on('SIGINT', () => {
    if (turn && !turn.signal.aborted) {
      turn.abort()
      out('\n[stopping this turn; press Ctrl+C again at the prompt to exit]\n')
    } else if (!turn) rl.close()
  })

  let midLine = false // true while assistant text is being streamed and the line is not ended
  const endLine = () => {
    if (midLine) out('\n')
    midLine = false
  }
  const sink: Sink = (event) => {
    if (event.type === 'text') {
      out(event.text)
      midLine = !event.text.endsWith('\n')
    } else if (event.type === 'tool-call') {
      endLine()
      // Calls that need approval are shown in full by the policy instead.
      if (describeCall({ id: event.id, name: event.name, input: event.input }) === undefined) out(`> ${visible(summarise(event.name, event.input))}\n`)
    } else if (event.type === 'tool-result') {
      out(`  [${event.name} ${event.status}] ${preview(event.output).replaceAll('\n', '\n    ')}\n`)
    } else if (event.type === 'warning') {
      endLine()
      out(`[warning] ${visible(event.message)}\n`)
    } else {
      endLine()
      const { inputTokens, outputTokens, model } = event.usage
      out(`  (tokens: ${inputTokens ?? '?'} in, ${outputTokens ?? '?'} out${model ? `, ${visible(model)}` : ''})\n`)
    }
  }

  const system = buildSystemPrompt({ cwd: opts.cwd, mode: 'interactive' })
  const tools = await createTools({ cwd: opts.cwd })
  let history: Message[] = []

  out(`Harness on ${opts.model.id} in ${opts.cwd}\nType a request. Ctrl+C stops a turn; Ctrl+C at the prompt, or "exit", quits.\n`)
  while (!closed) {
    let prompt: string
    try {
      prompt = (await rl.question('\n> ')).trim()
    } catch {
      break // the interface was closed while waiting
    }
    if (prompt === 'exit' || prompt === 'quit') break
    if (!prompt) continue

    turn = new AbortController()
    const signal = turn.signal
    const approve = interactivePolicy((question) => rl.question(question, { signal }), (text) => {
      endLine()
      out(text)
    })
    const result = await runTurn({ model: opts.model, system, tools, approve, sink, signal, history: [...history, { role: 'user', content: prompt }], maxSteps: opts.maxSteps })
    turn = undefined
    endLine()
    history = result.history
    if (result.stop === 'error') out(`[error] ${result.error}\n`)
    else if (result.stop === 'aborted') out('[turn stopped]\n')
    else if (result.stop === 'turn-cap') out('[stopped at the step cap; say "continue" to carry on]\n')
  }
  rl.close()
}
