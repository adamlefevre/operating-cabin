export interface RepoConfig {
  /** GitHub slug, e.g. `adamlefevre/gantry`. */
  slug: string
  /** Absolute local checkout path, used for launching sessions and matching transcripts. */
  path: string
}

export interface Config {
  repos: RepoConfig[]
  /** Slug of the repo in focus, or null for "all repos". */
  focus: string | null
}

export interface Issue {
  repo: string
  number: number
  title: string
  url: string
  labels: string[]
  updatedAt: string
}

/** Per-million-token rates in USD. */
export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite5m: number
  cacheWrite1h: number
}

export type PriceTable = Record<string, ModelPrice>

export interface SessionCost {
  sessionId: string
  /** Transcript project directory name, e.g. `C--Users-adam--home`. */
  project: string
  /** Local repo path this session ran in, when it matches a configured repo. */
  repoPath: string | null
  startedAt: string
  endedAt: string
  models: string[]
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
  usd: number
  /** Models seen in the transcript that have no entry in the price table. */
  unpriced: string[]
}

/** The contract between the renderer and the core. */
export interface Api {
  getConfig(): Promise<Config>
  setFocus(slug: string | null): Promise<Config>
  addRepo(repo: RepoConfig): Promise<Config>
  removeRepo(slug: string): Promise<Config>
  listIssues(slug?: string): Promise<{ issues: Issue[]; errors: Record<string, string> }>
  listSessions(): Promise<SessionCost[]>
  openUrl(url: string): Promise<void>
  /** Open a terminal in the repo's checkout running `claude`, optionally seeded with a prompt. */
  startSession(slug: string, prompt?: string): Promise<void>
}
