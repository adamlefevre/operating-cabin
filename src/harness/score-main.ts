import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parseMaxCost } from './headless'
import { createModel, MODEL_ENV, resolveSetting } from './model'
import { newRunId } from './runs'
import { formatReport, scoreHarness, SCORES_DIR, specificModel } from './score'
import { START_COMMIT, TASKS } from './score-tasks'

/** Entry point for `pnpm harness:score`. It calls a real model and costs money, so it is not part of `pnpm test`. */

const DEFAULT_MAX_COST = 0.5

const USAGE = `Usage:
  pnpm -s harness:score [--model gateway:<vendor>/<model>] [--max-cost <dollars>]

Runs the fixed tasks (${TASKS.map((t) => t.name).join(', ')}) on a real model and prints a scored report. This costs money.

  --model     A specific gateway model. Routers such as vercel/auto are refused. Defaults to ${MODEL_ENV}.
  --max-cost  Limit in US dollars for each task, not for all of them together. Defaults to ${DEFAULT_MAX_COST}.
              The last step of a task can go over it.

Exit codes: 0 every task passed, 2 a task failed, 3 aborted. 1 is a usage or start-up error.`

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { model: { type: 'string' }, 'max-cost': { type: 'string' }, help: { type: 'boolean', short: 'h', default: false } },
  })
  if (values.help) {
    process.stderr.write(USAGE + '\n')
    return 0
  }
  const setting = specificModel(resolveSetting(values.model))
  const maxCost = values['max-cost'] === undefined ? DEFAULT_MAX_COST : parseMaxCost(values['max-cost'])
  const outDir = join(SCORES_DIR, newRunId())

  const abort = new AbortController()
  // Kept for every signal, not just the first, so that pressing Ctrl+C twice cannot skip removing the worktree.
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, () => abort.abort())
  process.stderr.write(`Running ${TASKS.length} tasks on ${setting}, at most $${maxCost} each. Transcripts: ${outDir}\n`)
  const report = await scoreHarness({
    repo: resolve(import.meta.dirname, '../..'),
    commit: START_COMMIT,
    tasks: TASKS,
    model: createModel(setting),
    maxCost,
    outDir,
    signal: abort.signal,
    onResult: (r) => process.stderr.write(`${r.name}: ${r.pass ? 'pass' : 'FAIL'}\n`),
  })
  process.stdout.write(formatReport(report) + '\n')
  if (abort.signal.aborted) return 3
  return report.results.every((r) => r.pass) ? 0 : 2
}

main().then(
  (code) => (process.exitCode = code),
  (e) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    process.exitCode = 1
  },
)
