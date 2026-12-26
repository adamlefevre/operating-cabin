import { useEffect, useMemo, useState } from 'react'
import { errorMessage, sessionInRepo, totalUsd, windowTitle } from '../shared/match'
import { useStore } from './state'

const usd = (n: number) => `$${n.toFixed(2)}`

export function App() {
  const { config, issues, errors, sessions, label, loading, refresh, setFocus, addRepo, removeRepo, setLabel } =
    useStore()
  const [slug, setSlug] = useState('')
  const [path, setPath] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Electron copies the document title to the native window title.
  useEffect(() => {
    document.title = windowTitle(config.focus)
  }, [config.focus])

  async function handleAdd() {
    if (adding) return
    setAddError(null)
    setAdding(true)
    try {
      await addRepo({ slug, path })
      setSlug('')
      setPath('')
    } catch (err) {
      setAddError(errorMessage(err))
    } finally {
      setAdding(false)
    }
  }

  async function handleRemove(target: string) {
    if (removing) return
    setRemoveError(null)
    setRemoving(target)
    try {
      await removeRepo(target)
    } catch (err) {
      setRemoveError(errorMessage(err))
    } finally {
      setRemoving(null)
    }
  }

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
      <aside className="flex w-60 shrink-0 flex-col overflow-y-auto border-r border-white/10 p-3">
        <h1 className="mb-3 text-sm font-semibold tracking-wide text-white/60 uppercase">Operating Cabin</h1>
        <button
          type="button"
          className={`mb-1 block w-full rounded px-2 py-1 text-left ${!focusRepo ? 'bg-white/10' : 'hover:bg-white/5'}`}
          onClick={() => void setFocus(null)}
        >
          All repos
        </button>
        {config.repos.map((r) => (
          <div key={r.slug} className="mb-1 flex items-center gap-1">
            <button
              type="button"
              className={`min-w-0 flex-1 truncate rounded px-2 py-1 text-left ${config.focus === r.slug ? 'bg-white/10' : 'hover:bg-white/5'}`}
              title={`${r.slug}\n${r.path}`}
              onClick={() => void setFocus(r.slug)}
            >
              {r.slug.split('/')[1]}
            </button>
            <button
              type="button"
              className="shrink-0 rounded px-1.5 py-1 text-xs text-white/30 hover:bg-white/10 hover:text-white disabled:opacity-40"
              aria-label={`Remove ${r.slug}`}
              title={`Remove ${r.slug}`}
              disabled={removing !== null}
              onClick={() => void handleRemove(r.slug)}
            >
              ×
            </button>
          </div>
        ))}
        {config.repos.length === 0 && (
          <p className="mt-1 text-xs text-white/50">
            No repos yet. Add one below to track its issues and sessions.
          </p>
        )}
        {removeError && (
          <p role="alert" className="mt-2 rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs text-red-200">
            {removeError}
          </p>
        )}

        <form
          className="mt-4 flex flex-col gap-2 border-t border-white/10 pt-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void handleAdd()
          }}
        >
          <h2 className="text-xs font-semibold tracking-wide text-white/50 uppercase">Add repo</h2>
          <label className="flex flex-col gap-1 text-xs text-white/60">
            GitHub slug
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="owner/name"
              disabled={adding}
              className="w-full rounded border border-white/15 bg-white/5 px-2 py-1 text-xs text-white placeholder:text-white/30 focus:border-white/40 focus:outline-none disabled:opacity-50"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-white/60">
            Local checkout path
            <input
              type="text"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="C:\Users\you\repo"
              disabled={adding}
              className="w-full rounded border border-white/15 bg-white/5 px-2 py-1 text-xs text-white placeholder:text-white/30 focus:border-white/40 focus:outline-none disabled:opacity-50"
            />
          </label>
          {addError && (
            <p role="alert" className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs text-red-200">
              {addError}
            </p>
          )}
          <button
            type="submit"
            disabled={adding}
            className="rounded border border-white/15 bg-white/5 px-2 py-1 text-xs font-medium hover:bg-white/10 disabled:opacity-50"
          >
            {adding ? 'Adding…' : 'Add repo'}
          </button>
        </form>

        <button
          type="button"
          className="mt-4 self-start text-xs text-white/50 hover:text-white"
          onClick={() => void refresh()}
        >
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
