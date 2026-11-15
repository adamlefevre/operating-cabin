import { create } from 'zustand'
import type { Config, Issue, SessionCost } from '../shared/types'

interface State {
  config: Config
  issues: Issue[]
  errors: Record<string, string>
  sessions: SessionCost[]
  label: string | null
  loading: boolean
  refresh: () => Promise<void>
  setFocus: (slug: string | null) => Promise<void>
  setLabel: (label: string | null) => void
}

export const useStore = create<State>((set, get) => ({
  config: { repos: [], focus: null },
  issues: [],
  errors: {},
  sessions: [],
  label: null,
  loading: false,

  async refresh() {
    set({ loading: true })
    const config = await window.cabin.getConfig()
    set({ config })
    // Issues and costs are independent; one failing must not blank the other.
    const [issues, sessions] = await Promise.allSettled([
      window.cabin.listIssues(),
      window.cabin.listSessions(),
    ])
    set({
      issues: issues.status === 'fulfilled' ? issues.value.issues : [],
      errors:
        issues.status === 'fulfilled' ? issues.value.errors : { app: String((issues as PromiseRejectedResult).reason) },
      sessions: sessions.status === 'fulfilled' ? sessions.value : [],
      loading: false,
    })
  },

  async setFocus(slug) {
    set({ config: await window.cabin.setFocus(slug), label: null })
  },

  setLabel: (label) => set({ label }),
}))

