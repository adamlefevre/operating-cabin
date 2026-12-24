import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Config, RepoConfig } from '../shared/types'

export const defaultConfig = (): Config => ({ repos: [], focus: null })

/** JSON config on disk. Missing or corrupt files fall back to defaults. */
export class ConfigStore {
  constructor(private file: string) {}

  async load(): Promise<Config> {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as Partial<Config>
      const repos = Array.isArray(raw.repos) ? raw.repos : []
      const focus = repos.some((r) => r.slug === raw.focus) ? (raw.focus ?? null) : null
      return { repos, focus }
    } catch {
      return defaultConfig()
    }
  }

  private async save(c: Config): Promise<Config> {
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file, JSON.stringify(c, null, 2))
    return c
  }

  async setFocus(slug: string | null): Promise<Config> {
    const c = await this.load()
    if (slug !== null && !c.repos.some((r) => r.slug === slug)) throw new Error(`Unknown repo: ${slug}`)
    return this.save({ ...c, focus: slug })
  }

  async addRepo(repo: RepoConfig): Promise<Config> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo.slug)) throw new Error(`Invalid repo slug: ${repo.slug}`)
    const c = await this.load()
    const repos = [...c.repos.filter((r) => r.slug !== repo.slug), repo]
    return this.save({ ...c, repos })
  }

  async removeRepo(slug: string): Promise<Config> {
    const c = await this.load()
    return this.save({
      repos: c.repos.filter((r) => r.slug !== slug),
      focus: c.focus === slug ? null : c.focus,
    })
  }
}
