import type { RepoConfig, SessionCost } from './types'

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const SLUG_RE = /^[\w.-]+\/[\w.-]+$/
const ABS_PATH_RE = /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+|\/)/

/** True when a session ran in the repo's checkout or a subdirectory of it. */
export function sessionInRepo(s: SessionCost, repo: RepoConfig): boolean {
  if (!s.repoPath) return false
  const a = norm(s.repoPath)
  const b = norm(repo.path)
  return a === b || a.startsWith(b + '/')
}

export function totalUsd(sessions: SessionCost[]): number {
  return sessions.reduce((sum, s) => sum + s.usd, 0)
}

/** The window title. Time trackers record it, so it names the focused repo. */
export function windowTitle(focus: string | null): string {
  return focus ? `${focus} - Operating Cabin` : 'Operating Cabin'
}

/** Validates a repo entry before saving. Returns an error message, or null when valid. */
export function validateRepo(repo: RepoConfig): string | null {
  const slug = repo.slug.trim()
  const path = repo.path.trim()
  if (!SLUG_RE.test(slug)) return 'GitHub slug must be in owner/name format.'
  if (!ABS_PATH_RE.test(path)) return 'Path must be an absolute local checkout path.'
  return null
}

/** Strips Electron's IPC wrapper prefix from an error so the owner sees the underlying reason. */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}
