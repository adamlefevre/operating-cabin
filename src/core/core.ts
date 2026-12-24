import { readFile } from 'node:fs/promises'
import type { Api, PriceTable } from '../shared/types'
import { ConfigStore } from './config'
import { DEFAULT_PRICES, scanSessions } from './cost'
import { fetchAllIssues, type Exec, realExec } from './github'
import { startSession as launch, type Spawner } from './launch'

export interface CoreDeps {
  configFile: string
  /** Optional JSON file of `PriceTable` overrides, merged over the defaults. */
  pricesFile: string
  projectsDir: string
  openUrl: (url: string) => Promise<void>
  exec?: Exec
  spawner?: Spawner
}

async function loadPrices(file: string): Promise<PriceTable> {
  try {
    return { ...DEFAULT_PRICES, ...(JSON.parse(await readFile(file, 'utf8')) as PriceTable) }
  } catch {
    return DEFAULT_PRICES
  }
}

export function createCore(deps: CoreDeps): Api {
  const store = new ConfigStore(deps.configFile)
  const exec = deps.exec ?? realExec

  return {
    getConfig: () => store.load(),
    setFocus: (slug) => store.setFocus(slug),
    addRepo: (repo) => store.addRepo(repo),
    removeRepo: (slug) => store.removeRepo(slug),

    async listIssues(slug) {
      const c = await store.load()
      const slugs = slug ? [slug] : c.repos.map((r) => r.slug)
      return fetchAllIssues(slugs, exec)
    },

    async listSessions() {
      return scanSessions(deps.projectsDir, await loadPrices(deps.pricesFile))
    },

    openUrl(url) {
      // Only ever hand http(s) URLs to the OS; issue URLs come from GitHub but the UI is untrusted.
      if (!/^https:\/\/github\.com\//.test(url)) return Promise.reject(new Error('Refusing to open non-GitHub URL'))
      return deps.openUrl(url)
    },

    async startSession(slug, prompt) {
      const repo = (await store.load()).repos.find((r) => r.slug === slug)
      if (!repo) throw new Error(`Unknown repo: ${slug}`)
      launch(repo.path, prompt, deps.spawner)
    },
  }
}
