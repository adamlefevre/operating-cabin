import { create } from 'zustand'
import { validateRepo } from '../shared/match'
import type { Config, Issue, RepoConfig, SessionCost } from '../shared/types'

interface State {
  config: Config
  issues: Issue[]
  errors: Record<string, string>
  sessions: SessionCost[]
  label: string | null
  loading: boolean
  refresh: () => Promise<void>
  setFocus: (slug: string | null) => Promise<void>
  addRepo: (repo: RepoConfig) => Promise<void>
  removeRepo: (slug: string) => Promise<void>
  setLabel: (label: string | null) => void
}

export const useStore = create<State>((set, get) => {
  let loadSeq = 0

  async function loadData() {
    const seq = ++loadSeq
    // Issues and costs are independent; one failing must not blank the other.
    const [issues, sessions] = await Promise.allSettled([
      window.cabin.listIssues(),
      window.cabin.listSessions(),
    ])
    if (seq !== loadSeq) return
    const nextIssues = issues.status === 'fulfilled' ? issues.value.issues : []
    const currentLabel = get().label
    const labelStillExists = currentLabel !== null && nextIssues.some((i) => i.labels.includes(currentLabel))
    set({
      issues: nextIssues,
      errors:
        issues.status === 'fulfilled' ? issues.value.errors : { app: String((issues as PromiseRejectedResult).reason) },
      sessions: sessions.status === 'fulfilled' ? sessions.value : [],
      label: labelStillExists ? currentLabel : null,
      loading: false,
    })
  }

  return {
    config: { repos: [], focus: null },
    issues: [],
    errors: {},
    sessions: [],
    label: null,
    loading: false,

    async refresh() {
      set({ loading: true })
      try {
        const config = await window.cabin.getConfig()
        set({ config })
        await loadData()
      } catch (err) {
        set({ loading: false })
        throw err
      }
    },

    async setFocus(slug) {
      set({ config: await window.cabin.setFocus(slug), label: null })
    },

    async addRepo(repo) {
      const cleaned = { slug: repo.slug.trim(), path: repo.path.trim() }
      const invalid = validateRepo(cleaned)
      if (invalid) throw new Error(invalid)
      const config = await window.cabin.addRepo(cleaned)
      set({ config, loading: true })
      await loadData()
    },

    async removeRepo(slug) {
      const prevFocus = get().config.focus
      const config = await window.cabin.removeRepo(slug)
      const restErrors = { ...get().errors }
      delete restErrors[slug]
      set({
        config,
        issues: get().issues.filter((i) => i.repo !== slug),
        errors: restErrors,
        label: config.focus !== prevFocus ? null : get().label,
        loading: true,
      })
      await loadData()
    },

    setLabel: (label) => set({ label }),
  }
})

