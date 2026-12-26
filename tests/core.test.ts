import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ConfigStore } from '../src/core/config'
import { createCore } from '../src/core/core'
import { costOfTranscript, DEFAULT_PRICES } from '../src/core/cost'
import { fetchAllIssues } from '../src/core/github'
import { sessionCommand } from '../src/core/launch'
import { errorMessage, sessionInRepo, validateRepo, windowTitle } from '../src/shared/match'

const line = (o: unknown) => JSON.stringify(o)
const asst = (id: string, usage: object, model = 'claude-sonnet-5-5') =>
  line({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', cwd: 'C:\\r\\a', message: { id, model, usage } })

describe('cost', () => {
  it('dedupes streamed messages by id, keeping the last usage', () => {
    const text = [
      asst('m1', { input_tokens: 10, output_tokens: 1 }),
      asst('m1', { input_tokens: 10, output_tokens: 100 }),
      asst('m2', { output_tokens: 1_000_000 }),
    ].join('\n')
    const s = costOfTranscript(text, DEFAULT_PRICES, { sessionId: 's', project: 'p' })!
    expect(s.tokens.output).toBe(1_000_100)
    expect(s.usd).toBeCloseTo(15 + (10 * 3 + 100 * 15) / 1e6, 6)
    expect(s.repoPath).toBe('C:\\r\\a')
  })

  it('prices 1h and 5m cache writes separately, and falls back to 5m without a breakdown', () => {
    const split = asst('a', {
      cache_creation_input_tokens: 2_000_000,
      cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 },
    })
    expect(costOfTranscript(split, DEFAULT_PRICES, { sessionId: 's', project: 'p' })!.usd).toBeCloseTo(3.75 + 6)
    const flat = asst('a', { cache_creation_input_tokens: 1_000_000 })
    expect(costOfTranscript(flat, DEFAULT_PRICES, { sessionId: 's', project: 'p' })!.usd).toBeCloseTo(3.75)
  })

  it('flags unpriced models instead of silently costing them zero', () => {
    const s = costOfTranscript(asst('a', { output_tokens: 5 }, 'mystery-model'), DEFAULT_PRICES, {
      sessionId: 's',
      project: 'p',
    })!
    expect(s.usd).toBe(0)
    expect(s.unpriced).toEqual(['mystery-model'])
  })

  it('returns null for transcripts with no usage and skips corrupt lines', () => {
    expect(costOfTranscript('{"type":"user"}\nnot json', DEFAULT_PRICES, { sessionId: 's', project: 'p' })).toBeNull()
  })
})

describe('github', () => {
  it('keeps going when one repo fails and sorts newest first', async () => {
    const exec = async (_c: string, args: string[]) => {
      const slug = args[args.indexOf('-R') + 1]
      if (slug === 'o/bad') throw new Error('not found')
      const at = slug === 'o/a' ? '2026-01-01T00:00:00Z' : '2026-02-01T00:00:00Z'
      return JSON.stringify([{ number: 1, title: slug, url: `https://github.com/${slug}/issues/1`, updatedAt: at, labels: [{ name: 'x' }] }])
    }
    const r = await fetchAllIssues(['o/a', 'o/bad', 'o/b'], exec)
    expect(r.issues.map((i) => i.repo)).toEqual(['o/b', 'o/a'])
    expect(r.issues[0].labels).toEqual(['x'])
    expect(r.errors).toEqual({ 'o/bad': 'not found' })
  })
})

describe('config + core', () => {
  it('persists focus, rejects unknown repos, and clears focus when the repo is removed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cabin-'))
    const store = new ConfigStore(join(dir, 'c.json'))
    await store.addRepo({ slug: 'o/a', path: 'C:\\a' })
    await expect(store.setFocus('o/zzz')).rejects.toThrow()
    expect((await store.setFocus('o/a')).focus).toBe('o/a')
    expect((await store.removeRepo('o/a')).focus).toBeNull()
    await expect(store.addRepo({ slug: 'bad slug', path: 'x' })).rejects.toThrow()
  })

  it('refuses non-GitHub URLs and launches sessions in the repo path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cabin-'))
    const calls: unknown[] = []
    const core = createCore({
      configFile: join(dir, 'c.json'),
      pricesFile: join(dir, 'p.json'),
      projectsDir: join(dir, 'none'),
      openUrl: async (u) => void calls.push(u),
      spawner: (cmd, args, cwd) => void calls.push({ cmd, args, cwd }),
    })
    await core.addRepo({ slug: 'o/a', path: 'C:\\a' })
    await expect(core.openUrl('file:///etc/passwd')).rejects.toThrow()
    await expect(core.openUrl('https://github.com.evil.com/x')).rejects.toThrow()
    await core.openUrl('https://github.com/o/a/issues/1')
    await writeFile(join(dir, 'p.json'), '{}')
    expect(await core.listSessions()).toEqual([])
    if (process.platform === 'win32') {
      await core.startSession('o/a', 'hi; there')
      expect(calls.at(-1)).toEqual({ cmd: 'wt.exe', args: ['-d', 'C:\\a', 'claude', 'hi\\; there'], cwd: 'C:\\a' })
    }
  })

  it('builds the Windows Terminal command and rejects other platforms', () => {
    expect(sessionCommand('C:\\a', undefined, 'win32')).toEqual({ cmd: 'wt.exe', args: ['-d', 'C:\\a', 'claude'] })
    expect(() => sessionCommand('/a', undefined, 'linux')).toThrow()
  })
})

describe('match', () => {
  it('names the focused repo in the window title', () => {
    expect(windowTitle('me/a')).toBe('me/a - Operating Cabin')
    expect(windowTitle(null)).toBe('Operating Cabin')
  })

  const repo = { slug: 'o/a', path: 'C:\\Users\\x\\a' }
  const s = (repoPath: string | null) => ({ repoPath }) as never
  it('matches the checkout and subdirs case-insensitively, but not siblings with a shared prefix', () => {
    expect(sessionInRepo(s('c:/users/x/A'), repo)).toBe(true)
    expect(sessionInRepo(s('C:\\Users\\x\\a\\src'), repo)).toBe(true)
    expect(sessionInRepo(s('C:\\Users\\x\\a-other'), repo)).toBe(false)
    expect(sessionInRepo(s(null), repo)).toBe(false)
  })

  it('validates repo slugs and absolute checkout paths', () => {
    expect(validateRepo({ slug: 'adamlefevre/gantry', path: 'C:\\Users\\adam_\\gantry' })).toBeNull()
    expect(validateRepo({ slug: '  my-org.1/my_repo-2  ', path: '  C:/Users/adam_/gantry  ' })).toBeNull()
    expect(validateRepo({ slug: 'o/a', path: '/home/adam/gantry' })).toBeNull()
    expect(validateRepo({ slug: 'o/a', path: '\\\\server\\share\\gantry' })).toBeNull()

    expect(validateRepo({ slug: '', path: 'C:\\a' })).not.toBeNull()
    expect(validateRepo({ slug: 'no-slash', path: 'C:\\a' })).not.toBeNull()
    expect(validateRepo({ slug: 'a/b/c', path: 'C:\\a' })).not.toBeNull()
    expect(validateRepo({ slug: 'bad slug/a', path: 'C:\\a' })).not.toBeNull()
    expect(validateRepo({ slug: 'https://github.com/o/a', path: 'C:\\a' })).not.toBeNull()

    expect(validateRepo({ slug: 'o/a', path: '' })).not.toBeNull()
    expect(validateRepo({ slug: 'o/a', path: '   ' })).not.toBeNull()
    expect(validateRepo({ slug: 'o/a', path: 'relative/path' })).not.toBeNull()
    expect(validateRepo({ slug: 'o/a', path: './repo' })).not.toBeNull()
    expect(validateRepo({ slug: 'o/a', path: 'C:relative' })).not.toBeNull()
    expect(validateRepo({ slug: 'o/a', path: '\\root-relative' })).not.toBeNull()
    expect(validateRepo({ slug: 'o/a', path: '\\\\server' })).not.toBeNull()
  })

  it('strips Electron IPC wrapper prefixes from error messages', () => {
    expect(errorMessage(new Error("Error invoking remote method 'api:addRepo': Error: Invalid repo slug: bad"))).toBe(
      'Invalid repo slug: bad',
    )
    expect(errorMessage(new Error('Plain failure'))).toBe('Plain failure')
    expect(errorMessage('raw string')).toBe('raw string')
  })
})
