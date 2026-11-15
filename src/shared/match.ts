import type { RepoConfig, SessionCost } from './types'

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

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
