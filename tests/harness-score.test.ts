import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename as move, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { formatReport, scoreHarness, SCORES_DIR, specificModel, type ScoreTask } from '../src/harness/score'
import { START_COMMIT, TASKS } from '../src/harness/score-tasks'
import type { Model, ToolCall, Usage } from '../src/harness/types'

// Offline: a scripted fake model and local git. Nothing here runs code from a worktree.

const exec = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout.trim()

interface Step {
  text?: string
  calls?: [name: string, input: unknown][]
  usage?: Usage
  before?: () => unknown
}

/** One list of steps per task, in order. A new task is recognised by its one-message history. */
function fakeModel(...tasks: Step[][]): Model & { prompts: string[] } {
  const prompts: string[] = []
  let steps: Step[] = []
  let id = 0
  return {
    id: 'gateway:acme/one',
    prompts,
    async *stream({ messages }) {
      if (messages.length === 1) {
        prompts.push(messages[0].content as string)
        steps = [...(tasks[prompts.length - 1] ?? [])]
      }
      const step = steps.shift()
      if (!step) throw new Error('fake model ran out of steps')
      await step.before?.()
      if (step.text) yield { type: 'text', text: step.text }
      const calls: ToolCall[] = (step.calls ?? []).map(([name, input]) => ({ id: `c${id++}`, name, input }))
      for (const call of calls) yield { type: 'tool-call', call }
      const content = [
        ...(step.text ? [{ type: 'text', text: step.text }] : []),
        ...calls.map((c) => ({ type: 'tool-call', toolCallId: c.id, toolName: c.name, input: c.input })),
      ]
      yield { type: 'finish', messages: [{ role: 'assistant', content }], usage: step.usage ?? { inputTokens: 100, outputTokens: 20, cost: 0.01, model: 'acme/one' } }
    },
  }
}

const edit = (path: string, old_string: string, new_string: string): [string, unknown] => ['edit', { path, old_string, new_string }]
const signal = () => new AbortController().signal

/** A repo with one commit to start from and a later commit that changes the same file. */
async function repo() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'score-test-')))
  const root = join(base, 'repo')
  await mkdir(root)
  await git(root, 'init', '-q', '-b', 'main')
  const commit = async (content: string) => {
    await writeFile(join(root, 'a.txt'), content)
    await git(root, 'add', '.')
    await git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'x')
    return git(root, 'rev-parse', 'HEAD')
  }
  const start = await commit('one\n')
  await commit('later\n')
  return { root, start, outDir: join(base, 'scores', 'first') }
}

const toTwo: ScoreTask = {
  name: 'to-two',
  prompt: 'Change one to two.',
  check: ({ after }) => (after.get('a.txt') === 'two\n' ? undefined : `a.txt is ${JSON.stringify(after.get('a.txt'))}`),
}
const toTwoSteps: Step[] = [{ text: 'Editing.', calls: [edit('a.txt', 'one', 'two')] }, { text: 'Done.' }]

describe('scoring', () => {
  it('runs each task from the fixed commit in its own worktree and reports what happened', async () => {
    const { root, start, outDir } = await repo()
    const report = await scoreHarness({ repo: root, commit: start, tasks: [toTwo, { ...toTwo, name: 'again' }], model: fakeModel(toTwoSteps, toTwoSteps), maxCost: 1, outDir, signal: signal() })
    expect(report).toMatchObject({ model: 'gateway:acme/one', commit: start, maxCost: 1, servedBy: ['acme/one'], warnings: [] })
    expect(report.results).toHaveLength(2)
    for (const r of report.results) {
      expect(r).toMatchObject({ pass: true, stop: 'done', steps: 2, inputTokens: 200, outputTokens: 40, knownCost: 0.02, stepsWithoutCost: 0 })
      expect(r.seconds).toBeGreaterThanOrEqual(0)
    }
    // The repo itself is untouched.
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('later\n')
    expect(await git(root, 'status', '--porcelain')).toBe('')
  })

  it('starts every task from the same files, whatever the repo or an earlier task did', async () => {
    const { root, start, outDir } = await repo()
    const seen: unknown[] = []
    const look: ScoreTask = { ...toTwo, check: ({ before }) => void seen.push([...before]) }
    await scoreHarness({ repo: root, commit: start, tasks: [look, look], model: fakeModel(toTwoSteps, toTwoSteps), maxCost: 1, outDir, signal: signal() })
    expect(seen).toEqual([[['a.txt', 'one\n']], [['a.txt', 'one\n']]])
  })

  it('plants a seed before the run, and refuses one that does not fit without calling the model', async () => {
    const { root, start, outDir } = await repo()
    const model = fakeModel([{ calls: [edit('a.txt', 'broken', 'two')] }, { text: 'Fixed.' }])
    const seeded: ScoreTask = { ...toTwo, seed: { path: 'a.txt', from: 'one', to: 'broken' } }
    const bad: ScoreTask = { ...toTwo, name: 'bad', seed: { path: 'a.txt', from: 'nowhere', to: 'x' } }
    const { results } = await scoreHarness({ repo: root, commit: start, tasks: [seeded, bad], model, maxCost: 1, outDir, signal: signal() })
    expect(results[0]).toMatchObject({ pass: true })
    expect(results[1]).toMatchObject({ pass: false, stop: 'error', steps: 0, why: expect.stringContaining('does not fit') })
    expect(model.prompts).toHaveLength(1)
  })

  it('fails a task whose check fails, and one that did not finish even if its files are right', async () => {
    const { root, start, outDir } = await repo()
    const model = fakeModel(
      [{ text: 'Done, honestly.' }],
      [{ calls: [edit('a.txt', 'one', 'two')], usage: { inputTokens: 1, outputTokens: 1, cost: 2 } }],
      [{ calls: [edit('a.txt', 'one', 'two')] }],
      [{ calls: [edit('a.txt', 'one', 'two')], usage: { inputTokens: 1 } }],
    )
    const tasks = ['idle', 'dear', 'broke', 'unpriced'].map((name) => ({ ...toTwo, name }))
    const { results } = await scoreHarness({ repo: root, commit: start, tasks, model, maxCost: 1, outDir, signal: signal() })
    expect(results).toMatchObject([
      { pass: false, stop: 'done', why: 'a.txt is "one\\n"' },
      { pass: false, stop: 'cost-limit', knownCost: 2, why: expect.stringContaining('cost-limit') },
      { pass: false, stop: 'error', steps: 2, stepsWithoutCost: 1, why: expect.stringContaining('ran out of steps') },
      { pass: false, stop: 'error', steps: 1, stepsWithoutCost: 1, why: expect.stringContaining('cannot be enforced') },
    ])
    // A sum that misses a step is left out, never shown as the total.
    expect(results[2]).not.toHaveProperty('inputTokens')
    expect(results[3]).toMatchObject({ inputTokens: 1 })
    expect(results[3]).not.toHaveProperty('outputTokens')
  })

  it('judges only the text of the last step as the answer', async () => {
    const { root, start, outDir } = await repo()
    let answer = ''
    const task: ScoreTask = { ...toTwo, check: (r) => void (answer = r.answer) }
    await scoreHarness({ repo: root, commit: start, tasks: [task], model: fakeModel(toTwoSteps), maxCost: 1, outDir, signal: signal() })
    expect(answer).toBe('Done.')
  })

  it('removes only its own worktrees, and keeps the transcripts and the report', async () => {
    const { root, start, outDir } = await repo()
    const other = join(root, '..', 'other')
    const gone = join(root, '..', 'gone')
    await git(root, 'worktree', 'add', '-q', '--detach', other)
    // One whose folder is missing for now, which "git worktree prune" would drop.
    await git(root, 'worktree', 'add', '-q', '--detach', gone)
    await move(gone, gone + '-moved')
    const before = await git(root, 'worktree', 'list', '--porcelain')
    let during = ''
    const steps: Step[] = [{ ...toTwoSteps[0], before: async () => (during = await git(root, 'worktree', 'list', '--porcelain')) }, toTwoSteps[1]]
    const report = await scoreHarness({ repo: root, commit: start, tasks: [toTwo, { ...toTwo, name: 'broke' }], model: fakeModel(steps, []), maxCost: 1, outDir, signal: signal() })

    expect(during).toContain('harness-score-')
    expect(await git(root, 'worktree', 'list', '--porcelain')).toBe(before)
    expect(await readFile(join(other, 'a.txt'), 'utf8')).toBe('later\n')
    expect((await readdir(outDir)).sort()).toEqual(['broke.jsonl', 'report.json', 'runs', 'to-two.jsonl'])
    const transcript = (await readFile(join(outDir, 'to-two.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
    expect([transcript[0].type, transcript[0].maxCost, transcript.at(-1).type]).toEqual(['start', 1, 'stop'])
    expect(existsSync(transcript[0].cwd)).toBe(false)
    expect(JSON.parse(await readFile(join(outDir, 'report.json'), 'utf8'))).toEqual(report)
  })

  it('stops when aborted, still cleaning up and reporting', async () => {
    const { root, start, outDir } = await repo()
    const controller = new AbortController()
    const model = fakeModel([{ ...toTwoSteps[0], before: () => controller.abort() }])
    const report = await scoreHarness({ repo: root, commit: start, tasks: [toTwo, toTwo], model, maxCost: 1, outDir, signal: controller.signal })
    expect(report.results).toMatchObject([{ pass: false, stop: 'aborted' }])
    expect(report.warnings).toEqual([expect.stringContaining('1 of 2')])
    expect((await git(root, 'worktree', 'list')).split('\n')).toHaveLength(1)
  })

  it('leaves the sums out when an abort hid the last step, but keeps its cost', async () => {
    const { root, start, outDir } = await repo()
    const controller = new AbortController()
    const inner = fakeModel(toTwoSteps)
    let step = 0
    // Aborts just as the second step finishes: the loop counts its cost but reports no usage for it.
    const model: Model = {
      id: inner.id,
      async *stream(request) {
        step++
        for await (const event of inner.stream(request)) {
          if (step === 2 && event.type === 'finish') controller.abort()
          yield event
        }
      },
    }
    const { results } = await scoreHarness({ repo: root, commit: start, tasks: [toTwo], model, maxCost: 1, outDir, signal: controller.signal })
    expect(results[0]).toMatchObject({ stop: 'aborted', steps: 2, knownCost: 0.02 })
    expect(results[0]).not.toHaveProperty('inputTokens')
  })

  it('still reports what was spent when the transcript cannot be written, and says so', async () => {
    const { root, start, outDir } = await repo()
    await mkdir(join(outDir, 'to-two.jsonl'), { recursive: true }) // a folder in the way
    const report = await scoreHarness({ repo: root, commit: start, tasks: [toTwo], model: fakeModel(toTwoSteps), maxCost: 1, outDir, signal: signal() })
    expect(report.results[0]).toMatchObject({ pass: true, steps: 2, knownCost: 0.02 })
    expect(report.warnings).toEqual([expect.stringContaining('transcript of to-two')])
  })

  it('warns when more than one model served the runs', async () => {
    const { root, start, outDir } = await repo()
    const model = fakeModel([toTwoSteps[0], { text: 'Done.', usage: { cost: 0.01, model: 'acme/two' } }])
    const report = await scoreHarness({ repo: root, commit: start, tasks: [toTwo], model, maxCost: 1, outDir, signal: signal() })
    expect(report.servedBy).toEqual(['acme/one', 'acme/two'])
    expect(report.warnings).toEqual([expect.stringContaining('cannot be compared')])
  })

  it('says so when the starting commit is not in the clone', async () => {
    const { root, outDir } = await repo()
    await expect(scoreHarness({ repo: root, commit: '1'.repeat(40), tasks: [toTwo], model: fakeModel(), maxCost: 1, outDir, signal: signal() })).rejects.toThrow(/not in this clone/)
  })

  it('keeps scores in the home folder, not in the repo', () => {
    expect(SCORES_DIR.startsWith(homedir())).toBe(true)
    expect(SCORES_DIR.startsWith(process.cwd())).toBe(false)
  })
})

describe('the model to score', () => {
  it('must be a specific one', () => {
    for (const ok of ['gateway:acme/one', 'gateway:vercel/v0-1.5-md', 'gateway:acme/autocoder-2', 'gateway:acme/one:free']) expect(specificModel(ok)).toBe(ok)
    for (const router of ['gateway:vercel/auto', 'gateway:Vercel/AUTO', 'gateway:openrouter/auto', 'gateway:openrouter/auto:free', 'gateway:vercel/auto ', 'gateway:acme/chat-latest', 'gateway:acme/latest-chat', 'gateway:acme/x-latest:thinking', 'gateway:vmc/coding-agent']) {
      expect(() => specificModel(router), router).toThrow(/cannot be compared/)
    }
  })

  it('must report its cost, so that the limit holds', () => {
    for (const direct of ['anthropic:one', 'openai:one']) expect(() => specificModel(direct), direct).toThrow(/only gateway reports costs/)
  })
})

describe('report', () => {
  it('names the model and gives every task its row, never showing an unknown cost as $0', () => {
    const base = { stop: 'done' as const, steps: 3, inputTokens: 1200, outputTokens: 50, knownCost: 0.0123, stepsWithoutCost: 0, seconds: 4.5 }
    const text = formatReport({
      model: 'gateway:acme/one', servedBy: ['acme/one-2026'], commit: 'abc', harness: 'def-dirty', startedAt: '2026-01-01T00:00:00.000Z', maxCost: 0.5, maxSteps: 25,
      results: [
        { ...base, name: 'good', pass: true },
        { ...base, name: 'partly', pass: false, why: 'it did not finish: no | credit\nat all', stop: 'error', stepsWithoutCost: 1, inputTokens: undefined, outputTokens: undefined },
        { ...base, name: 'unknown', pass: false, why: 'x', knownCost: 0, stepsWithoutCost: 1 },
      ],
      warnings: ['careful'],
    })
    expect(text).toContain('gateway:acme/one')
    expect(text).toContain('acme/one-2026')
    expect(text).toContain('def-dirty')
    expect(text).toContain('| good | pass | done | 3 | 1200 | 50 | $0.0123 | 4.5 s |')
    expect(text).toContain('| partly | FAIL | error | 3 | ? | ? | $0.0123 + ? | 4.5 s |')
    expect(text).toContain('| unknown | FAIL | done | 3 | 1200 | 50 | ? | 4.5 s |')
    expect(text).toContain('1 of 3 passed')
    expect(text).toContain('- partly: it did not finish: no | credit at all')
    expect(text).toContain('careful')
  })
})

describe('the fixed tasks', () => {
  const repoRoot = resolve(import.meta.dirname, '..')
  const MATCH = 'src/shared/match.ts'
  const APP = 'src/renderer/App.tsx'
  const COST = 'src/core/cost.ts'
  const explain: Step[] = [
    { calls: [['search', { pattern: 'message\\.id' }]] },
    { text: 'It parses each line.\n\n- **kept-line:** `last`\n- **default-rate:** `cacheWrite5m`\n- **no-price-field:** `unpriced`\n' },
  ]
  const rename = (name: string): Step[] => [
    { calls: [edit(MATCH, 'function totalUsd(', `function ${name}(`), edit(APP, 'sessionInRepo, totalUsd,', `sessionInRepo, ${name},`), edit(APP, 'usd(totalUsd(', `usd(${name}(`)] },
    { text: 'Renamed.' },
  ]
  const fix: Step[] = [{ calls: [edit(COST, 'write1 * p.cacheWrite5m', 'write1 * p.cacheWrite1h')] }, { text: 'Fixed.' }]

  const score = async (...steps: Step[][]) => {
    const outDir = join(await mkdtemp(join(tmpdir(), 'score-test-')), 'out')
    return (await scoreHarness({ repo: repoRoot, commit: START_COMMIT, tasks: TASKS, model: fakeModel(...steps), maxCost: 1, outDir, signal: signal() })).results
  }

  it('pass when done right', async () => {
    const results = await score(explain, rename('sumUsd'), fix)
    expect(results.map((r) => [r.name, r.why])).toEqual([['explain', undefined], ['two-file-edit', undefined], ['fix-failing-test', undefined]])
  })

  it('allow a comment beside a right change', async () => {
    const commented: Step[] = [{ calls: [edit(COST, '      write1 * p.cacheWrite5m', '      // One-hour writes have their own rate.\n      write1 * p.cacheWrite1h')] }, { text: 'Fixed.' }]
    expect((await score(explain, rename('sumUsd'), commented))[2].why).toBeUndefined()
  })

  it('allow a trailing comment on the fix, and small differences in how a fact is written', async () => {
    const trailing: Step[] = [{ calls: [edit(COST, 'write1 * p.cacheWrite5m) /', 'write1 * p.cacheWrite1h) / // one-hour rate')] }, { text: 'Fixed.' }]
    const loose: Step[] = [{ text: 'Notes.\n\nkept-line: last (the last wins)\n- `default-rate`: `p.cacheWrite5m`.\n**no-price-field: SessionCost.unpriced**' }]
    const results = await score(loose, rename('sumUsd'), trailing)
    expect(results.map((r) => r.why)).toEqual([undefined, undefined, undefined])
  })

  it('do not let comments hide other changes', async () => {
    const comment = '      // If the breakdown is absent'
    const noCheck: Step[] = [{ calls: [edit(COST, "import { readdir,", "// @ts-nocheck\nimport { readdir,"), ...fix[0].calls!] }, { text: 'Fixed.' }]
    const junk: Step[] = [{ calls: [...rename('sumUsd')[0].calls!, edit(MATCH, 'export function sumUsd(', '// Renamed.\nexport function sumUsd(')] }, { text: 'Renamed.' }]
    const first = await score([{ text: 'kept-line: last or first\ndefault-rate: cacheWrite5m\nno-price-field: unpriced' }], junk, noCheck)
    expect(first.map((r) => r.pass)).toEqual([false, false, false])
    expect(first[0].why).toContain('last or first')

    const deleted: Step[] = [{ calls: [edit(COST, comment.trimStart() + ', treat all cache writes as 5-minute writes.\n', '\n'), ...fix[0].calls!] }, { text: 'Fixed.' }]
    expect((await score(explain, rename('sumUsd'), deleted))[2]).toMatchObject({ pass: false, why: expect.stringContaining('breakdown is absent') })
  })

  it('fail when done wrong, and say how', async () => {
    const wrongAnswer: Step[] = [{ text: 'kept-line: first\ndefault-rate: cacheWrite5m\nno-price-field: unpriced' }]
    const oneFile: Step[] = [{ calls: [edit(MATCH, 'function totalUsd(', 'function sumUsd(')] }, { text: 'Renamed.' }]
    const editedTest: Step[] = [{ calls: [edit('tests/core.test.ts', 'toBeCloseTo(3.75 + 6)', 'toBeCloseTo(7.5)')] }, { text: 'Fixed.' }]
    const first = await score(wrongAnswer, oneFile, editedTest)
    expect(first.map((r) => r.pass)).toEqual([false, false, false])
    expect(first[0].why).toContain('kept-line')
    expect(first[1].why).toContain(APP)
    expect(first[2].why).toContain('tests/core.test.ts')

    const meddled: Step[] = [{ calls: [edit('notes.md', '', 'hi')] }, explain[1]]
    const extraFile: Step[] = [{ calls: [edit('notes.md', '', 'hi'), ...rename('sumUsd')[0].calls!] }, { text: 'Renamed.' }]
    const second = await score(meddled, extraFile, [{ text: 'All fixed!' }])
    expect(second.map((r) => r.pass)).toEqual([false, false, false])
    expect(second[0].why).toContain('notes.md')
    expect(second[1].why).toContain('notes.md')
    expect(second[2].why).toContain(COST)
  })
})
