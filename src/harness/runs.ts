import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { Message } from './types'

/**
 * Saved headless runs, one JSON file each, so that a run can be resumed with feedback.
 * They hold file contents and command output, so they live in the owner's home folder and never in a repo.
 */
export const RUNS_DIR = join(homedir(), '.operating-cabin', 'harness-runs')

export interface SavedRun {
  id: string
  /** The `provider:model` setting the run last used. */
  model: string
  /** The worktree the run works in. */
  cwd: string
  history: Message[]
}

const VERSION = 1
const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{8}$/

/** Such as `20261226-233215-1a2b3c4d`: the UTC start time, so that files sort by age, and a random part. */
export function newRunId(now = new Date()): string {
  return `${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${randomBytes(4).toString('hex')}`
}

const messageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), content: z.string() }),
  // The provider's own message: checked only as far as `historyProblem` needs, and kept whole.
  z.looseObject({ role: z.literal('assistant'), content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]) }),
  z.object({
    role: z.literal('tool'),
    content: z.array(
      z.object({
        type: z.literal('tool-result'),
        toolCallId: z.string(),
        toolName: z.string(),
        output: z.object({ type: z.enum(['text', 'error-text']), value: z.string() }),
      }),
    ),
  }),
])

const fileSchema = z.object({
  version: z.literal(VERSION),
  id: z.string(),
  model: z.string().min(1),
  cwd: z.string().min(1),
  history: z.array(messageSchema).min(1),
})

/** Why a history cannot be sent to a model, or `undefined` when every tool call in it has exactly one result. */
function historyProblem(history: Message[]): string | undefined {
  if (history[0]?.role !== 'user') return 'it does not start with a user message'
  let open: string[] = [] // calls still waiting for their result
  for (const message of history) {
    if (message.role === 'tool') {
      for (const { toolCallId } of message.content) {
        const at = open.indexOf(toolCallId)
        if (at === -1) return `it has a result for "${toolCallId}" without an open call`
        open.splice(at, 1)
      }
    } else {
      if (open.length) break
      if (message.role === 'assistant' && Array.isArray(message.content)) {
        open = message.content.filter((part) => part.type === 'tool-call').map((part) => String(part.toolCallId))
      }
    }
  }
  return open.length ? `the tool call "${open[0]}" has no result` : undefined
}

/** Writes the run, replacing what was saved for it before. The file is swapped in whole, so a crash cannot leave half of one. */
export async function saveRun(dir: string, run: SavedRun): Promise<void> {
  // Readable by the owner only, where the file system supports it.
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, `${run.id}.json`)
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify({ version: VERSION, ...run }), { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, file)
}

/** Reads a saved run, or throws with a message that says what is wrong with it. */
export async function loadRun(dir: string, id: string): Promise<SavedRun> {
  // The id becomes a file name, so nothing but the exact shape is accepted.
  if (!RUN_ID.test(id)) throw new Error(`"${id}" is not a run id. Use the "run" value from the start or stop line of a headless run.`)
  const file = join(dir, `${id}.json`)
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`There is no saved run ${id} in ${dir}.`)
    throw new Error(`The saved run ${id} could not be read: ${(e as Error).message}`)
  }

  const damaged = (why: string) => new Error(`The saved run ${id} is damaged and cannot be resumed: ${why}. File: ${file}`)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw damaged('it is not valid JSON')
  }
  const parsed = fileSchema.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw damaged(`${issue.path.join('.') || 'file'}: ${issue.message}`)
  }
  const { model, cwd, history } = parsed.data
  if (parsed.data.id !== id) throw damaged(`it holds run ${parsed.data.id}`)
  const problem = historyProblem(history)
  if (problem) throw damaged(problem)
  return { id, model, cwd, history }
}
