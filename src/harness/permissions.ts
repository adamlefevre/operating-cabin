import { guardCommand } from './guard'
import type { ApprovalPolicy, ToolCall } from './types'

/** Asks the owner one question and returns the typed line. Rejects if the turn is aborted while waiting. */
export type Ask = (question: string) => Promise<string>

/**
 * Make control characters visible. An approval prompt must show the real command, so escape
 * sequences that could hide or rewrite part of it on screen are printed as text instead.
 */
export function visible(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) => {
    return `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  })
}

const prefixed = (prefix: string, text: string) => visible(text).split('\n').map((line) => prefix + line).join('\n')

/** What the owner is shown before deciding. `undefined` means the call needs no approval. */
export function describeCall(call: ToolCall): string | undefined {
  const input = call.input as Record<string, unknown>
  if (call.name === 'edit') {
    const oldText = String(input.old_string ?? '')
    const head = oldText === '' ? `Create ${visible(String(input.path))}` : `Edit ${visible(String(input.path))}`
    const removed = oldText === '' ? [] : [prefixed('- ', oldText)]
    return [head, ...removed, prefixed('+ ', String(input.new_string ?? ''))].join('\n')
  }
  if (call.name === 'shell') {
    const timeout = input.timeout_seconds === undefined ? '' : ` (timeout ${input.timeout_seconds}s)`
    return `Run in PowerShell${timeout}:\n${prefixed('  ', String(input.command))}`
  }
  if (call.name === 'read' || call.name === 'search') return undefined
  return `Call ${call.name} with ${visible(JSON.stringify(input))}`
}

/**
 * The interactive policy: read and search run without asking; a shell command the guard blocks is
 * refused without asking; everything else is shown in full and needs a "y". Any other answer refuses, and text other than "n" is passed to the model as the reason.
 */
export function interactivePolicy(ask: Ask, print: (text: string) => void): ApprovalPolicy {
  return async (call) => {
    const description = describeCall(call)
    if (description === undefined) return { allow: true }
    if (call.name === 'shell') {
      const blocked = guardCommand(String((call.input as { command?: unknown }).command ?? ''))
      if (blocked !== undefined) return { allow: false, reason: blocked }
    }
    print(`\n${description}\n`)
    const answer = (await ask('Allow? [y = yes, n = no, or type a reason to refuse] ')).trim()
    if (/^(y|yes)$/i.test(answer)) return { allow: true }
    if (answer === '' || /^(n|no)$/i.test(answer)) return { allow: false, reason: 'the owner refused this call and gave no reason.' }
    return { allow: false, reason: `the owner refused this call and said: ${answer}` }
  }
}
