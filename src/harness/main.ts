import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { runInteractive } from './cli'
import { EXIT_CODES, parseMaxCost, runHeadless } from './headless'
import { createModel, MODEL_ENV, resolveSetting } from './model'

/** Entry point for `pnpm harness`. Parses arguments and hands over to one of the two callers. */

const USAGE = `Usage:
  pnpm harness [--model provider:model] [--cwd <dir>]
  pnpm -s harness --headless [--model provider:model] [--cwd <worktree>] [--max-steps <n>] [--max-cost <dollars>] [--allow-shell "<command>"]... "<prompt>"

  --model        provider:model, where provider is gateway, anthropic or openai. Defaults to ${MODEL_ENV}.
  --cwd          Directory the tools work in. Defaults to the current directory.
  --headless     Run one prompt with nobody present. JSON lines on stdout. The directory must be a linked git worktree.
  --max-steps    Cap on model steps in a turn.
  --max-cost     Headless only: stop once the reported cost reaches this many US dollars. A step's cost is only
                 known after it finishes, so the last step can go over the limit. If a step reports no cost,
                 the run says the limit cannot be enforced and stops with an error. Only gateway reports costs.
  --allow-shell  Headless only, repeatable: an exact shell command that may run. Without it every command is refused.

Headless exit codes: 0 done, ${EXIT_CODES['turn-cap']} step cap reached, ${EXIT_CODES.aborted} aborted, ${EXIT_CODES.error} error, ${EXIT_CODES['cost-limit']} cost limit reached. 1 is a usage or start-up error.`

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      headless: { type: 'boolean', default: false },
      model: { type: 'string' },
      cwd: { type: 'string' },
      'max-steps': { type: 'string' },
      'max-cost': { type: 'string' },
      'allow-shell': { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  if (values.help) {
    process.stderr.write(USAGE + '\n')
    return 0
  }
  const cwd = resolve(values.cwd ?? process.cwd())
  const maxSteps = values['max-steps'] === undefined ? undefined : Number(values['max-steps'])
  if (maxSteps !== undefined && !(Number.isInteger(maxSteps) && maxSteps > 0)) throw new Error('--max-steps must be a positive whole number.')
  const maxCost = values['max-cost'] === undefined ? undefined : parseMaxCost(values['max-cost'])

  if (!values.headless) {
    if (values['allow-shell']) throw new Error('--allow-shell only applies with --headless.')
    if (maxCost !== undefined) throw new Error('--max-cost only applies with --headless.')
    await runInteractive({ model: createModel(resolveSetting(values.model)), cwd, maxSteps })
    return 0
  }

  const abort = new AbortController()
  process.once('SIGINT', () => abort.abort())
  process.once('SIGTERM', () => abort.abort())
  return runHeadless({
    prompt: positionals.join(' '),
    cwd,
    model: createModel(resolveSetting(values.model)),
    writeLine: (line) => void process.stdout.write(line + '\n'),
    signal: abort.signal,
    maxSteps,
    maxCost,
    allowShell: values['allow-shell'],
  })
}

main().then(
  (code) => (process.exitCode = code),
  (e) => {
    // Usage and start-up errors go to stderr so that headless stdout stays JSON lines only.
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    process.exitCode = 1
  },
)
