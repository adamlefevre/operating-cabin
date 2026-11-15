import { useEffect, useMemo } from 'react'
import { sessionInRepo, totalUsd } from '../shared/match'
import { useStore } from './state'

const usd = (n: number) => `$${n.toFixed(2)}`

export function App() {
  const { config, issues, errors, sessions, label, loading, refresh, setFocus, setLabel } = useStore()
  useEffect(() => {
    void refresh()
  }, [refresh])

  const focusRepo = config.repos.find((r) => r.slug === config.focus) ?? null

  const visibleIssues = useMemo(
    () =>
      issues
        .filter((i) => !focusRepo || i.repo === focusRepo.slug)
        .filter((i) => !label || i.labels.includes(label)),
    [issues, focusRepo, label],
  )
  const labels = useMemo(
    () => [...new Set(issues.filter((i) => !focusRepo || i.repo === focusRepo.slug).flatMap((i) => i.labels))].sort(),
    [issues, focusRepo],
  )
  const visibleSessions = useMemo(
    () => (focusRepo ? sessions.filter((s) => sessionInRepo(s, focusRepo)) : sessions),
    [sessions, focusRepo],
  )

  return (
    <div className="flex h-full">
      <aside className="w-56 shrink-0 border-r border-white/10 p-3">
        <h1 className="mb-3 text-sm font-semibold tracking-wide text-white/60 uppercase">Operating Cabin</h1>
        <button
          className={`mb-1 block w-full rounded px-2 py-1 text-left ${!focusRepo ? 'bg-white/10' : 'hover:bg-white/5'}`}
          onClick={() => void setFocus(null)}
        >
          All repos
        </button>
        {config.repos.map((r) => (
          <button
            key={r.slug}
            className={`mb-1 block w-full rounded px-2 py-1 text-left ${config.focus === r.slug ? 'bg-white/10' : 'hover:bg-white/5'}`}
            onClick={() => void setFocus(r.slug)}
          >
            {r.slug.split('/')[1]}
          </button>
        ))}
        {config.repos.length === 0 && (
          <p className="text-xs text-white/50">
            No repos yet. Add them to config.json in the app data folder (see README).
          </p>
        )}
        <button className="mt-4 text-xs text-white/50 hover:text-white" onClick={() => void refresh()}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-auto p-4">
        <section className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">{focusRepo ? focusRepo.slug : 'All repos'}</h2>
          <div className="text-sm text-white/60" title="Estimate from local transcripts and placeholder rates">
            Est. cost {usd(totalUsd(visibleSessions))} across {visibleSessions.length} sessions
          </div>
        </section>

        {Object.entries(errors).map(([k, v]) => (
          <div key={k} className="rounded border border-red-500/40 bg-red-500/10 p-2 text-sm">
            {k}: {v}
          </div>
        ))}

        <section>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-white/70">Open issues ({visibleIssues.length})</h3>
            {labels.map((l) => (
              <button
                key={l}
                onClick={() => setLabel(label === l ? null : l)}
                className={`rounded-full border px-2 text-xs ${label === l ? 'border-white/60 bg-white/15' : 'border-white/15'}`}
              >
                {l}
              </button>
            ))}
          </div>
          <ul className="divide-y divide-white/5">
            {visibleIssues.map((i) => (
              <li key={i.url} className="flex items-center gap-2 py-1.5">
                <span className="w-32 shrink-0 truncate text-xs text-white/40">{i.repo.split('/')[1]}</span>
                <button
                  className="min-w-0 flex-1 truncate text-left hover:underline"
                  onClick={() => void window.cabin.openUrl(i.url)}
                >
                  #{i.number} {i.title}
                </button>
                <span className="text-xs text-white/40">{i.labels.join(', ')}</span>
                <button
                  className="rounded border border-white/15 px-2 text-xs hover:bg-white/10"
                  onClick={() =>
                    void window.cabin.startSession(i.repo, `Look at ${i.url} and tell me what it needs.`)
                  }
                >
                  Start session
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold text-white/70">Recent sessions</h3>
          <ul className="divide-y divide-white/5 text-sm">
            {visibleSessions.slice(0, 15).map((s) => (
              <li key={s.sessionId} className="flex items-center gap-3 py-1">
                <span className="w-40 shrink-0 text-xs text-white/40">{s.endedAt.slice(0, 16).replace('T', ' ')}</span>
                <span className="min-w-0 flex-1 truncate text-white/60">{s.repoPath ?? s.project}</span>
                <span className="text-xs text-white/40">{s.models.join(', ')}</span>
                <span className="w-16 text-right tabular-nums">
                  {usd(s.usd)}
                  {s.unpriced.length > 0 && <span title={`No price for ${s.unpriced.join(', ')}`}> ?</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  )
}
