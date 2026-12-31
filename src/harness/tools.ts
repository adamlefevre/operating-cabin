import { spawn } from 'node:child_process'
import { mkdir, open, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { isSecretName, withoutProviderKeys } from './guard'
import type { Tool } from './types'

export const LIMITS = {
  readLines: 2000,
  readChars: 100_000,
  searchMatches: 100,
  searchLineChars: 300,
  searchFileBytes: 1_000_000,
  shellChars: 30_000,
  shellTimeoutSeconds: 120,
  shellMaxTimeoutSeconds: 600,
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'out', 'dist'])

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
const hasCode = (e: unknown, code: string) => (e as NodeJS.ErrnoException)?.code === code

/** Real path of `p`, following junctions and symlinks. For a path that does not exist yet, the real path of its nearest existing ancestor plus the rest. */
async function realOf(p: string): Promise<string> {
  const rest: string[] = []
  let current = p
  for (;;) {
    try {
      return join(await realpath(current), ...rest.reverse())
    } catch (e) {
      const parent = dirname(current)
      if (!hasCode(e, 'ENOENT') || parent === current) throw e
      rest.push(basename(current))
      current = parent
    }
  }
}

/**
 * Turn a path the model gave into a real absolute path inside `root`, or throw.
 * `root` must already be a real path. Refuses anything outside it, files that may hold secrets and `.git`.
 */
export async function resolveInside(root: string, given: string): Promise<string> {
  const asked = resolve(root, given)
  const real = await realOf(asked)
  const rel = relative(fold(root), fold(real))
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`"${given}" is outside the working directory. Only paths inside ${root} are allowed.`)
  }
  const segments = [...relative(root, asked).split(sep), ...relative(root, real).split(sep)]
  if (segments.some(isSecretName)) throw new Error(`"${given}" may hold secrets (.env files, private keys, credential files). These are never read, searched or edited.`)
  if (segments.some((s) => s.toLowerCase() === '.git')) throw new Error(`"${given}" is inside .git, which the file tools do not touch.`)
  return real
}

const shown = (root: string, real: string) => relative(root, real).split(sep).join('/') || '.'

// ---------------------------------------------------------------------------------------------
// Shell executor (injectable, so tests never start a process)
// ---------------------------------------------------------------------------------------------

export interface ShellResult {
  exitCode: number | null
  output: string
  timedOut: boolean
}

export type ShellExec = (command: string, opts: { cwd: string; timeoutMs: number; signal: AbortSignal }) => Promise<ShellResult>

export const SHELL_EXECUTABLE = 'powershell.exe'

/** Gathers output as it arrives without holding all of it: the first `max` characters and the last `max`. */
export function collectOutput(max: number) {
  let head = ''
  let tail = ''
  let dropped = 0
  const trim = () => {
    if (tail.length <= max) return
    dropped += tail.length - max
    tail = tail.slice(-max)
  }
  return {
    add(chunk: string) {
      const room = max - head.length
      head += chunk.slice(0, room)
      tail += chunk.slice(room)
      if (tail.length > 2 * max) trim() // not on every chunk, which would copy the tail each time
    },
    text() {
      trim()
      return dropped ? `${head}\n[... ${dropped} characters were not kept ...]\n${tail}` : head + tail
    },
  }
}

/** Runs one command in Windows PowerShell 5.1, without the provider keys in its environment. On timeout or abort the whole process tree is killed. */
export const realShell: ShellExec = (command, { cwd, timeoutMs, signal }) =>
  new Promise((done, fail) => {
    const child = spawn(SHELL_EXECUTABLE, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
      cwd,
      env: withoutProviderKeys(process.env),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const output = collectOutput(2 * LIMITS.shellChars)
    let timedOut = false
    const collect = (chunk: Buffer) => output.add(chunk.toString('utf8'))
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)

    const killTree = () => {
      if (child.pid === undefined) return
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
      } else child.kill('SIGKILL')
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, timeoutMs)
    signal.addEventListener('abort', killTree, { once: true })
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', killTree)
    }
    child.on('error', (e) => {
      cleanup()
      fail(e)
    })
    child.on('close', (exitCode) => {
      cleanup()
      done({ exitCode, output: output.text(), timedOut })
    })
    if (signal.aborted) killTree()
  })

// ---------------------------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------------------------

/** Keep the start and the end of long output, and say what was dropped. */
export function capOutput(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, Math.floor(max * 0.4))
  const tail = text.slice(text.length - Math.floor(max * 0.6))
  return `${head}\n[... ${text.length - head.length - tail.length} characters left out of the middle ...]\n${tail}`
}

/** Colour and text style codes only. Codes that move the cursor or clear text are kept, so that whoever prints the output can show them. */
const withoutColour = (text: string) => text.replace(/\u001b\[[0-9;:]*m/g, '')

export function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) count++
  return count
}

async function isBinary(file: string): Promise<boolean> {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(8000)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).includes(0)
  } finally {
    await handle.close()
  }
}

export interface ToolOptions {
  /** The working directory. Every file path is confined to it and the shell starts in it. */
  cwd: string
  shell?: ShellExec
}

export async function createTools(opts: ToolOptions): Promise<Tool[]> {
  const root = await realpath(opts.cwd)
  const shell = opts.shell ?? realShell

  const read: Tool = {
    name: 'read',
    description:
      `Read a text file inside the working directory. Returns the lines prefixed with their line number and a tab; ` +
      `the prefix is not part of the file. Returns at most ${LIMITS.readLines} lines per call and says when there are more; ` +
      `use start_line and end_line to read the rest. Cannot read files that may hold secrets (.env, private keys) or anything outside the working directory.`,
    schema: z.object({
      path: z.string().describe('File path, relative to the working directory.'),
      start_line: z.number().int().min(1).optional().describe('First line to return, counting from 1.'),
      end_line: z.number().int().min(1).optional().describe('Last line to return, inclusive.'),
    }),
    async run({ path, start_line, end_line }: { path: string; start_line?: number; end_line?: number }) {
      const file = await resolveInside(root, path)
      const info = await stat(file).catch(() => undefined)
      if (!info) throw new Error(`No such file: ${path}`)
      if (info.isDirectory()) throw new Error(`${path} is a directory. Use search to find files in it.`)
      if (await isBinary(file)) throw new Error(`${path} looks like a binary file and was not read.`)

      const lines = (await readFile(file, 'utf8')).split(/\r?\n/)
      if (lines.at(-1) === '') lines.pop()
      if (lines.length === 0) return `${path} is empty.`
      const first = start_line ?? 1
      if (first > lines.length) throw new Error(`${path} has ${lines.length} lines; start_line ${first} is past the end.`)
      let last = Math.min(end_line ?? lines.length, lines.length, first + LIMITS.readLines - 1)
      if (last < first) throw new Error(`end_line ${end_line} is before start_line ${first}.`)

      let body = ''
      let line = first
      for (; line <= last; line++) {
        const next = `${line}\t${lines[line - 1]}\n`
        if (body.length + next.length > LIMITS.readChars && body) break
        body += next
      }
      last = line - 1
      const wanted = Math.min(end_line ?? lines.length, lines.length)
      const note =
        last < wanted
          ? `\n[Truncated: showing lines ${first}-${last} of ${lines.length}. Call read again with start_line ${last + 1} for more.]`
          : first > 1 || last < lines.length
            ? `\n[Lines ${first}-${last} of ${lines.length}.]`
            : ''
      return body.slice(0, LIMITS.readChars + 2000) + note
    },
  }

  const search: Tool = {
    name: 'search',
    description:
      `Search file contents inside the working directory with a JavaScript regular expression, one line at a time. ` +
      `Returns matches as path:line: text, at most ${LIMITS.searchMatches}, and says when there were more. ` +
      `Skips .git, node_modules, out, dist, files that may hold secrets and binary files. To search for literal text, escape regex characters.`,
    schema: z.object({
      pattern: z.string().min(1).describe('JavaScript regular expression, matched against each line.'),
      path: z.string().optional().describe('Directory or file to search, relative to the working directory. Defaults to all of it.'),
      ignore_case: z.boolean().optional().describe('Match without regard to letter case.'),
    }),
    async run({ pattern, path, ignore_case }: { pattern: string; path?: string; ignore_case?: boolean }, { signal }) {
      let regex: RegExp
      try {
        regex = new RegExp(pattern, ignore_case ? 'i' : '')
      } catch (e) {
        throw new Error(`Invalid regular expression: ${(e as Error).message}`)
      }
      const start = await resolveInside(root, path ?? '.')
      const info = await stat(start).catch(() => undefined)
      if (!info) throw new Error(`No such file or directory: ${path}`)

      const matches: string[] = []
      let more = false
      const searchFile = async (file: string) => {
        const size = (await stat(file)).size
        if (size > LIMITS.searchFileBytes || (await isBinary(file))) return
        const lines = (await readFile(file, 'utf8')).split(/\r?\n/)
        for (let i = 0; i < lines.length; i++) {
          if (!regex.test(lines[i])) continue
          if (matches.length >= LIMITS.searchMatches) {
            more = true
            return
          }
          const text = lines[i].length > LIMITS.searchLineChars ? lines[i].slice(0, LIMITS.searchLineChars) + ' [line cut]' : lines[i]
          matches.push(`${shown(root, file)}:${i + 1}: ${text.trim()}`)
        }
      }
      const walk = async (dir: string): Promise<void> => {
        const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          if (more || signal.aborted) return
          // Links and junctions are not followed, so a search can never leave the working directory.
          if (entry.isSymbolicLink() || isSecretName(entry.name)) continue
          const full = join(dir, entry.name)
          if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name.toLowerCase())) await walk(full)
          } else if (entry.isFile()) {
            await searchFile(full).catch(() => undefined) // unreadable files are skipped
          }
        }
      }
      if (info.isDirectory()) await walk(start)
      else await searchFile(start)

      if (matches.length === 0) return `No matches for /${pattern}/ in ${shown(root, start)}.`
      const note = more ? `\n[Stopped at ${LIMITS.searchMatches} matches; there are more. Narrow the pattern or the path.]` : ''
      return matches.join('\n') + note
    },
  }

  const edit: Tool = {
    name: 'edit',
    description:
      `Replace one exact piece of text in a file inside the working directory. old_string must appear exactly once in the file, ` +
      `character for character including indentation, and without the line-number prefix that read adds; include enough ` +
      `surrounding lines to make it unique. Fails if it appears zero times or more than once. To create a new file, give a path ` +
      `that does not exist and an empty old_string; new_string becomes the whole file. Cannot edit files that may hold secrets.`,
    schema: z.object({
      path: z.string().describe('File path, relative to the working directory.'),
      old_string: z.string().describe('Exact text to replace. Empty only when creating a new file.'),
      new_string: z.string().describe('Text to put in its place.'),
    }),
    async run({ path, old_string, new_string }: { path: string; old_string: string; new_string: string }) {
      const file = await resolveInside(root, path)
      const info = await stat(file).catch(() => undefined)
      if (info?.isDirectory()) throw new Error(`${path} is a directory.`)

      if (!info) {
        if (old_string !== '') throw new Error(`No such file: ${path}. To create it, call edit with an empty old_string.`)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, new_string, { encoding: 'utf8', flag: 'wx' })
        return `Created ${path} (${new_string.split('\n').length} lines).`
      }
      if (old_string === '') throw new Error(`${path} already exists. Give the exact text to replace in old_string.`)
      if (old_string === new_string) throw new Error('old_string and new_string are the same; nothing to change.')

      const before = await readFile(file, 'utf8')
      // Models write \n; a file with Windows line endings would otherwise never match across lines.
      const crlf = before.includes('\r\n')
      const fit = (s: string) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s)
      const count = countOccurrences(before, fit(old_string))
      if (count === 0) {
        throw new Error(`old_string was not found in ${path}. It must match exactly, including whitespace. Read the file again and copy the text from it.`)
      }
      if (count > 1) {
        throw new Error(`old_string appears ${count} times in ${path}. Add surrounding lines so that it matches exactly once.`)
      }
      await writeFile(file, before.replace(fit(old_string), () => fit(new_string)), 'utf8')
      return `Edited ${path}.`
    },
  }

  const shellTool: Tool = {
    name: 'shell',
    description:
      `Run one command in Windows PowerShell 5.1 (${SHELL_EXECUTABLE}), starting in the working directory. This is not bash: ` +
      `chain with ";" not "&&", and use PowerShell syntax. Returns the exit code and the combined output, capped at ` +
      `${LIMITS.shellChars} characters. The command is killed after timeout_seconds (default ${LIMITS.shellTimeoutSeconds}, ` +
      `at most ${LIMITS.shellMaxTimeoutSeconds}). It cannot ask for input. Every command needs approval and may be refused. ` +
      `Commands that name a secret file, force-push, push to main or master, or use --no-verify are always refused.`,
    schema: z.object({
      command: z.string().min(1).describe('The PowerShell command to run.'),
      timeout_seconds: z.number().int().min(1).max(LIMITS.shellMaxTimeoutSeconds).optional(),
    }),
    async run({ command, timeout_seconds }: { command: string; timeout_seconds?: number }, { signal }) {
      const seconds = timeout_seconds ?? LIMITS.shellTimeoutSeconds
      const result = await shell(command, { cwd: root, timeoutMs: seconds * 1000, signal })
      const output = capOutput(withoutColour(result.output).trimEnd(), LIMITS.shellChars) || '(no output)'
      if (signal.aborted) throw new Error(`The command was stopped.\n${output}`)
      if (result.timedOut) throw new Error(`Timed out after ${seconds} seconds and was killed.\n${output}`)
      return `Exit code ${result.exitCode}.\n${output}`
    },
  }

  return [read, search, edit, shellTool]
}
