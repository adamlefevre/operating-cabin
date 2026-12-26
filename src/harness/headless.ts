import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { guardCommand } from './guard'
import { DEFAULT_MAX_STEPS, runTurn } from './loop'
import { buildSystemPrompt } from './prompt'
import { newRunId, saveRun, type SavedRun } from './runs'
import { createTools, type ShellExec } from './tools'
import type { ApprovalPolicy, HarnessEvent, Message, Model, Spend, StopReason } from './types'

/** The second caller of the loop: no terminal, no stdin, nobody to ask. */

export const EXIT_CODES: Record<StopReason, number> = { done: 0, 'turn-cap': 2, aborted: 3, error: 4, 'cost-limit': 5 }

/** Reads the `--max-cost` value. Throws on anything but a positive number of dollars. */
export function parseMaxCost(value: string): number {
  const dollars = Number(value)
  if (!(Number.isFinite(dollars) && dollars > 0)) throw new Error('--max-cost must be a positive number of US dollars, for example 0.50.')
  return dollars
}

/**
 * The worktree policy. It never asks. File tools are allowed because the path rules already
 * confine them to the working directory. Shell is refused unless the command is, character for
 * character, one the caller put on the allowlist, and the guard does not block it. A worktree is not a sandbox: an allowlisted
 * command runs with the owner's full access.
 */
export function worktreePolicy(allowShell: string[] = []): ApprovalPolicy {
  const allowed = new Set(allowShell)
  return (call) => {
    if (call.name === 'read' || call.name === 'search' || call.name === 'edit') return { allow: true }
    if (call.name === 'shell') {
      const { command } = call.input as { command: string }
      const blocked = guardCommand(command)
      if (blocked !== undefined) return { allow: false, reason: blocked }
      if (allowed.has(command)) return { allow: true }
      const list = allowed.size ? `Allowed commands, exactly as written: ${[...allowed].join(' | ')}.` : 'No shell commands are allowed in this run.'
      return { allow: false, reason: `nobody is present to approve shell commands. ${list} Carry on without it.` }
    }
    return { allow: false, reason: `the tool "${call.name}" is not allowed in a headless run.` }
  }
}

/** A linked git worktree has a `.git` file; a main checkout has a `.git` directory. */
export async function isLinkedWorktree(dir: string): Promise<boolean> {
  const info = await stat(join(dir, '.git')).catch(() => undefined)
  return info?.isFile() ?? false
}

export interface HeadlessOptions {
  /** The task, or the feedback when resuming. */
  prompt: string
  /** The worktree to work in. When resuming, the saved run's own worktree is used instead. */
  cwd: string
  /** Where runs are saved. Must be outside any repo; see `RUNS_DIR`. */
  runsDir: string
  /** A saved run to continue, from `loadRun`. Its permissions and limits are not saved, so they are whatever is passed here. */
  resume?: SavedRun
  model: Model
  /** Receives one JSON object per call, already serialised, without the newline. */
  writeLine: (line: string) => void
  signal: AbortSignal
  maxSteps?: number
  /** US dollars. See `TurnOptions.maxCost`. */
  maxCost?: number
  allowShell?: string[]
  shell?: ShellExec
}

/** What a line says. Every line is written with a `time` in front: when it was written, as an ISO 8601 UTC timestamp. */
export type HeadlessLine = HarnessEvent | { type: 'start'; run: string; resumed?: true; model: string; cwd: string; maxSteps: number; maxCost?: number; allowShell: string[] } | ({ type: 'stop'; reason: StopReason; error?: string; run?: string } & Spend)

/**
 * Runs one prompt to completion and returns the process exit code. The last line written is always the `stop` line.
 * It carries the run id when the whole run was saved, however the run ended.
 */
export async function runHeadless(opts: HeadlessOptions): Promise<number> {
  const emit = (line: HeadlessLine) => opts.writeLine(JSON.stringify({ time: new Date().toISOString(), ...line }))
  const stop = (reason: StopReason, error?: string, spend: Spend = { knownCost: 0, stepsWithoutCost: 0 }, run?: string) => {
    emit({ type: 'stop', reason, ...(error !== undefined && { error }), ...(run !== undefined && { run }), ...spend })
    return EXIT_CODES[reason]
  }
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS
  const { maxCost } = opts
  const allowShell = opts.allowShell ?? []
  const { resume, runsDir } = opts
  const cwd = resume?.cwd ?? opts.cwd

  try {
    if (!opts.prompt.trim()) return stop('error', resume ? 'No feedback was given to resume with.' : 'No prompt was given.')
    if (resume && !(await stat(cwd).catch(() => undefined))) {
      return stop('error', `The worktree of run ${resume.id} no longer exists: ${cwd}. Start a new run instead.`)
    }
    if (!(await isLinkedWorktree(cwd))) {
      return stop('error', `${cwd} is not a linked git worktree (its .git is not a file). Headless runs only write to a worktree made with "git worktree add", never to a main checkout.`)
    }
    const run = resume?.id ?? newRunId()
    const save = (history: Message[]) => saveRun(runsDir, { id: run, model: opts.model.id, cwd, history })
    const history: Message[] = [...(resume?.history ?? []), { role: 'user', content: opts.prompt }]
    // Saved before the first step too, so that a folder that cannot be written fails before anything is paid for.
    await save(history)
    emit({ type: 'start', run, ...(resume && { resumed: true as const }), model: opts.model.id, cwd, maxSteps, ...(maxCost !== undefined && { maxCost }), allowShell })
    const result = await runTurn({
      model: opts.model,
      system: buildSystemPrompt({ cwd, mode: 'headless', allowedShell: allowShell }),
      tools: await createTools({ cwd, shell: opts.shell }),
      approve: worktreePolicy(allowShell),
      sink: emit,
      signal: opts.signal,
      history,
      maxSteps,
      maxCost,
    })
    try {
      await save(result.history)
    } catch (e) {
      // The work itself is done, so the run keeps its own stop reason.
      emit({ type: 'warning', message: `This run could not be saved, so resuming it would not include what just happened: ${e instanceof Error ? e.message : String(e)}` })
      return stop(result.stop, result.error, result.spend)
    }
    return stop(result.stop, result.error, result.spend, run)
  } catch (e) {
    return stop('error', e instanceof Error ? e.message : String(e))
  }
}
