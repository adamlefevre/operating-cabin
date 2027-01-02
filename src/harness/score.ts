import { execFile } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { runHeadless, type HeadlessLine } from './headless'
import { DEFAULT_MAX_STEPS } from './loop'
import { parseSetting } from './model'
import type { Model, Spend, StopReason } from './types'

/**
 * Scores the harness on a fixed set of tasks, so that a prompt or tool change can be compared with a
 * baseline. Each task is an ordinary headless run in a throwaway worktree of a fixed commit. The checks
 * compare text; nothing the model wrote is ever run.
 */

/** Transcripts and reports. They hold file contents, so they live in the owner's home folder and never in a repo. */
export const SCORES_DIR = join(homedir(), '.operating-cabin', 'harness-scores')

/** Every file in a worktree except `.git`: path with forward slashes, to its text with `\n` line endings. */
export type Files = ReadonlyMap<string, string>

export interface ScoreTask {
  name: string
  prompt: string
  /** Breaks the starting point in a known way before the run. `from` must be in the file exactly once. */
  seed?: { path: string; from: string; to: string }
  /**
   * Why the run failed the task, or `undefined` when it passed. `before` is the starting point with the
   * seed applied, and `answer` is the text of the model's last step. Must not run anything from the worktree.
   */
  check(run: { before: Files; after: Files; answer: string }): string | undefined
}

export interface TaskResult extends Spend {
  name: string
  pass: boolean
  /** Why it did not pass. */
  why?: string
  stop: StopReason
  /** Model steps started, including one cut short. */
  steps: number
  /** Left out when a step did not report them, because the sum would be too low. */
  inputTokens?: number
  outputTokens?: number
  seconds: number
}

export interface ScoreReport {
  /** The model setting that was asked for. */
  model: string
  /** The models that the steps say served them. */
  servedBy: string[]
  /** The commit every task starts from. */
  commit: string
  /** The version of the harness that was scored, ending in `-dirty` when it had uncommitted changes. */
  harness: string
  startedAt: string
  /** US dollars per task. */
  maxCost: number
  maxSteps: number
  results: TaskResult[]
  /** Anything that makes the results less comparable, or that was left behind. */
  warnings: string[]
}

export interface ScoreOptions {
  /** Any checkout of the repo the tasks are about. Only its list of worktrees is touched. */
  repo: string
  commit: string
  tasks: ScoreTask[]
  model: Model
  maxCost: number
  /** A new folder for this score's transcripts and report. Must be outside any repo; see `SCORES_DIR`. */
  outDir: string
  signal: AbortSignal
  onResult?: (result: TaskResult) => void
}

const execute = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await execute('git', args, { cwd, windowsHide: true })).stdout.trim()
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Returns the setting if its results can be compared between runs, or throws. A router or an alias can
 * pick another model each time. A direct provider reports no cost, so its runs cannot have a cost limit.
 */
export function specificModel(setting: string): string {
  const { provider, modelId } = parseSetting(setting)
  // `auto` or `latest` as a word of its own, also with a suffix such as `:free`; not a name that contains it.
  if (/(^|[/:@\s-])(auto(?=$|[:@\s])|latest(?=$|[:@\s-]))/i.test(modelId) || /^vmc\//i.test(modelId)) {
    throw new Error(`"${setting}" can stand for different models, so its results cannot be compared. Name a specific model: --model gateway:<vendor>/<model>.`)
  }
  if (provider !== 'gateway') {
    throw new Error(`"${setting}" cannot be scored: only gateway reports costs, and every task runs with a cost limit. Use --model gateway:<vendor>/<model>.`)
  }
  return setting
}

async function readFiles(root: string): Promise<Files> {
  const files = new Map<string, string>()
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const full = join(entry.parentPath, entry.name)
    const path = relative(root, full).split(sep).join('/')
    if (path === '.git') continue // a linked worktree's .git is one file
    files.set(path, (await readFile(full, 'utf8')).replace(/\r\n/g, '\n'))
  }
  return files
}

async function plant({ path, from, to }: NonNullable<ScoreTask['seed']>, root: string): Promise<void> {
  const text = await readFile(join(root, path), 'utf8')
  if (text.split(from).length !== 2) throw new Error(`The seed for ${path} does not fit the starting commit.`)
  await writeFile(join(root, path), text.replace(from, () => to), 'utf8')
}

/** What a run's transcript says happened. */
function summarise(lines: HeadlessLine[]) {
  const usages = lines.flatMap((l) => (l.type === 'usage' ? [l.usage] : []))
  const stop = lines.at(-1)
  if (stop?.type !== 'stop') throw new Error('The run ended without a stop line.')
  // An abort that lands just as a step finishes leaves that step's cost in the total but no usage line for it.
  const shown = usages.reduce((total, u) => total + (u.cost ?? 0), 0)
  const hidden = stop.knownCost - shown > 1e-9 ? 1 : 0
  const steps = usages.filter((u) => u.cost !== undefined).length + stop.stepsWithoutCost + hidden
  const sum = (key: 'inputTokens' | 'outputTokens') =>
    steps === usages.length && usages.every((u) => u[key] !== undefined) ? usages.reduce((total, u) => total + u[key]!, 0) : undefined
  const lastResult = lines.findLastIndex((l) => l.type === 'tool-result')
  return {
    stop,
    steps,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    answer: lines.slice(lastResult + 1).flatMap((l) => (l.type === 'text' ? [l.text] : [])).join(''),
    servedBy: usages.flatMap((u) => u.model ?? []),
  }
}

/** Runs the tasks one after another and returns the report, which is also saved as `report.json`. */
export async function scoreHarness(opts: ScoreOptions): Promise<ScoreReport> {
  const { repo, commit, tasks, model, maxCost, outDir, signal } = opts
  await git(repo, 'cat-file', '-e', `${commit}^{commit}`).catch(() => {
    throw new Error(`The starting commit ${commit} is not in this clone. Fetch the full history first: git fetch --unshallow`)
  })
  const report: ScoreReport = {
    model: model.id,
    servedBy: [],
    commit,
    harness: await git(repo, 'describe', '--always', '--dirty', '--abbrev=12', '--exclude=*'),
    startedAt: new Date().toISOString(),
    maxCost,
    maxSteps: DEFAULT_MAX_STEPS,
    results: [],
    warnings: [],
  }
  // Made before anything is paid for. Readable by the owner only, where the file system supports it.
  await mkdir(outDir, { recursive: true, mode: 0o700 })

  for (const task of tasks) {
    if (signal.aborted) break
    const result = await runTask(task)
    report.results.push(result)
    opts.onResult?.(result)
  }
  if (report.servedBy.length > 1) report.warnings.push(`More than one model served these runs (${report.servedBy.join(', ')}), so the results cannot be compared.`)
  if (report.results.length < tasks.length) report.warnings.push(`Stopped early: ${report.results.length} of ${tasks.length} tasks were run.`)
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  return report

  async function runTask(task: ScoreTask): Promise<TaskResult> {
    const parent = await mkdtemp(join(tmpdir(), 'harness-score-'))
    const worktree = join(parent, 'work')
    const started = performance.now()
    const seconds = () => Math.round((performance.now() - started) / 100) / 10
    let ran: ReturnType<typeof summarise> | undefined
    try {
      // Line endings are fixed too, so that every machine starts from the same bytes.
      await git(repo, '-c', 'core.autocrlf=false', 'worktree', 'add', '--quiet', '--detach', worktree, commit)
      if (task.seed) await plant(task.seed, worktree)
      const before = await readFiles(worktree)

      const lines: HeadlessLine[] = []
      let unwritten: string | undefined
      await runHeadless({
        prompt: task.prompt,
        cwd: worktree,
        runsDir: join(outDir, 'runs'),
        model,
        writeLine: (line) => {
          lines.push(JSON.parse(line))
          try {
            appendFileSync(join(outDir, `${task.name}.jsonl`), line + '\n', { mode: 0o600 })
          } catch (e) {
            // The run is being paid for, so it goes on and its result still counts.
            unwritten ??= message(e)
          }
        },
        signal,
        maxSteps: DEFAULT_MAX_STEPS,
        maxCost,
      })
      if (unwritten !== undefined) report.warnings.push(`The transcript of ${task.name} is incomplete: ${unwritten}`)
      ran = summarise(lines)
      report.servedBy = [...new Set([...report.servedBy, ...ran.servedBy])]
      const why = ran.stop.reason === 'done'
        ? task.check({ before, after: await readFiles(worktree), answer: ran.answer })
        : `it did not finish: ${ran.stop.error ?? ran.stop.reason}`
      return result(why, ran)
    } catch (e) {
      return result(`it could not be scored: ${message(e)}`, ran)
    } finally {
      await remove(parent, worktree)
    }

    function result(why: string | undefined, r: typeof ran): TaskResult {
      return {
        name: task.name,
        pass: why === undefined,
        ...(why !== undefined && { why }),
        stop: r?.stop.reason ?? 'error',
        steps: r?.steps ?? 0,
        ...(r?.inputTokens !== undefined && { inputTokens: r.inputTokens }),
        ...(r?.outputTokens !== undefined && { outputTokens: r.outputTokens }),
        knownCost: r?.stop.knownCost ?? 0,
        stepsWithoutCost: r?.stop.stepsWithoutCost ?? 0,
        seconds: seconds(),
      }
    }
  }

  /** Removes one worktree made above, by its own path. Never prunes, which could drop someone else's. */
  async function remove(parent: string, worktree: string): Promise<void> {
    try {
      if ((await readdir(parent)).length) await git(repo, 'worktree', 'remove', '--force', worktree)
      await rm(parent, { recursive: true, force: true })
    } catch (e) {
      report.warnings.push(`The worktree ${worktree} could not be removed: ${message(e)}`)
    }
  }
}

/** The report as markdown, ready to paste into the docs. An unknown number is `?`, never 0. */
export function formatReport(report: ScoreReport): string {
  const cost = ({ knownCost, stepsWithoutCost }: Spend) => {
    const known = `$${knownCost.toFixed(4)}`
    if (!stepsWithoutCost) return known
    return knownCost ? `${known} + ?` : '?'
  }
  const failed = report.results.filter((r) => !r.pass)
  return [
    `Model: ${report.model} (served by: ${report.servedBy.join(', ') || 'unknown'})`,
    `Harness: ${report.harness}. Tasks start from: ${report.commit}`,
    `Started: ${report.startedAt}. Limits per task: $${report.maxCost}, ${report.maxSteps} steps`,
    '',
    '| Task | Result | Stop | Steps | Input tokens | Output tokens | Cost | Time |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.results.map((r) => `| ${[r.name, r.pass ? 'pass' : 'FAIL', r.stop, r.steps, r.inputTokens ?? '?', r.outputTokens ?? '?', cost(r), `${r.seconds} s`].join(' | ')} |`),
    '',
    `${report.results.length - failed.length} of ${report.results.length} passed.`,
    ...failed.map((r) => `- ${r.name}: ${r.why?.replace(/\s+/g, ' ')}`),
    ...report.warnings.map((w) => `Warning: ${w}`),
  ].join('\n')
}
