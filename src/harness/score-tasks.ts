import type { Files, ScoreTask } from './score'

/**
 * The fixed task set. Changing a task, its check or the starting commit makes earlier baselines
 * incomparable, so record a new baseline in docs/harness-plan.md when you do.
 *
 * Each task has one right outcome, so its check can compare text instead of running what the model wrote.
 * The price is that an unusual but working solution fails; the report says which line differed.
 */

/** The commit every task starts from, on `main`. It is older than this file, so a run cannot find the answers here. */
export const START_COMMIT = '7ca9b96306d3cfbfe4e70edf992ede7d94b3aca2'

/** Lines that matter: without indentation, blank lines and whole-line `//` comments, which a right solution may add. */
const significant = (text: string) => text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'))

/** Why `after` is not `before` with exactly these files changed to this content, or `undefined` when it is. */
function differs(before: Files, after: Files, changed: Record<string, string> = {}): string | undefined {
  for (const path of after.keys()) if (!before.has(path)) return `it created ${path}`
  for (const [path, original] of before) {
    const text = after.get(path)
    if (text === undefined) return `${path} is gone`
    const expected = changed[path]
    if (expected === undefined) {
      if (text !== original) return `it changed ${path}, which the task did not need`
      continue
    }
    const want = significant(expected)
    const got = significant(text)
    const at = Array.from({ length: Math.max(want.length, got.length) }, (_, i) => i).find((i) => want[i] !== got[i])
    if (at !== undefined) return `${path} is not as expected: wanted "${want[at] ?? '(end of file)'}", found "${got[at] ?? '(end of file)'}"`
  }
  return undefined
}

/** The value on a `key: value` line, whatever markdown is around it. The last such line counts. */
const stated = (answer: string, key: string) => [...answer.matchAll(new RegExp(`^\\W*${key}\\W+(\\w+)\\W*$`, 'gim'))].at(-1)?.[1]

const FACTS = { 'kept-line': 'last', 'default-rate': 'cacheWrite5m', 'no-price-field': 'unpriced' }

const explain: ScoreTask = {
  name: 'explain',
  prompt: `Find the code that estimates what a Claude Code session cost from its transcript, and explain in a few sentences how it works. Do not change any files.

End your answer with these three lines, filled in from the code, one word each:
kept-line: <when several transcript lines share one message id, which of them counts: first, last or all>
default-rate: <the price field used for cache writes when the transcript does not split them by duration>
no-price-field: <the field of the result that lists models without a price>`,
  check({ before, after, answer }) {
    const wrong = Object.entries(FACTS).find(([key, value]) => stated(answer, key)?.toLowerCase() !== value.toLowerCase())
    if (wrong) return `its answer for ${wrong[0]} was "${stated(answer, wrong[0]) ?? '(missing)'}", not "${wrong[1]}"`
    return differs(before, after)
  },
}

const twoFileEdit: ScoreTask = {
  name: 'two-file-edit',
  prompt: 'Rename the function totalUsd to sumUsd everywhere it is defined or used in this repository. Change nothing else.',
  check({ before, after }) {
    const renamed = [...before].filter(([, text]) => /\btotalUsd\b/.test(text)).map(([path, text]) => [path, text.replace(/\btotalUsd\b/g, 'sumUsd')])
    return differs(before, after, Object.fromEntries(renamed))
  },
}

const COST = 'src/core/cost.ts'
const RIGHT = 'write1 * p.cacheWrite1h'
const BROKEN = 'write1 * p.cacheWrite5m'

const fixFailingTest: ScoreTask = {
  name: 'fix-failing-test',
  seed: { path: COST, from: RIGHT, to: BROKEN },
  prompt: `A test fails. Find the cause and fix the code, not the test.

 FAIL  tests/core.test.ts > cost > prices 1h and 5m cache writes separately, and falls back to 5m without a breakdown
AssertionError: expected 7.5 to be close to 9.75, received difference is 2.25, but expected 0.005`,
  check: ({ before, after }) => differs(before, after, { [COST]: before.get(COST)!.replace(BROKEN, RIGHT) }),
}

export const TASKS: ScoreTask[] = [explain, twoFileEdit, fixFailingTest]
