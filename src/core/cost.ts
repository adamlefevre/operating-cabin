import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ModelPrice, PriceTable, SessionCost } from '../shared/types'

/**
 * PLACEHOLDER RATES. These are not verified against Anthropic's current price list.
 * Check the pricing page and pass an override table (merged over these defaults)
 * before trusting the dollar figures.
 */
export const DEFAULT_PRICES: PriceTable = {
  'claude-sonnet-5-5': { input: 3, output: 15, cacheRead: 0.3, cacheWrite5m: 3.75, cacheWrite1h: 6 },
  'claude-opus-5-5': { input: 15, output: 75, cacheRead: 1.5, cacheWrite5m: 18.75, cacheWrite1h: 30 },
  'claude-haiku-5-5': { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 },
}

interface Usage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
}

interface Entry {
  type?: string
  timestamp?: string
  cwd?: string
  message?: { id?: string; model?: string; usage?: Usage }
}

export function priceFor(prices: PriceTable, model: string): ModelPrice | undefined {
  if (prices[model]) return prices[model]
  // Allow dated or suffixed ids such as `claude-sonnet-5-5-20260101`.
  const key = Object.keys(prices).find((k) => model.startsWith(k))
  return key ? prices[key] : undefined
}

export function usageUsd(u: Usage, p: ModelPrice): number {
  const w5 = u.cache_creation?.ephemeral_5m_input_tokens
  const w1 = u.cache_creation?.ephemeral_1h_input_tokens
  // If the breakdown is absent, treat all cache writes as 5-minute writes.
  const write5 = w5 ?? (w1 === undefined ? (u.cache_creation_input_tokens ?? 0) : 0)
  const write1 = w1 ?? 0
  return (
    ((u.input_tokens ?? 0) * p.input +
      (u.output_tokens ?? 0) * p.output +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      write5 * p.cacheWrite5m +
      write1 * p.cacheWrite1h) /
    1_000_000
  )
}

/**
 * Cost of one transcript. A streamed assistant message can appear on several lines with the
 * same `message.id`; the last line carries the final usage, so dedupe by id keeping the last.
 */
export function costOfTranscript(
  text: string,
  prices: PriceTable,
  meta: { sessionId: string; project: string },
): SessionCost | null {
  const byId = new Map<string, { model: string; usage: Usage }>()
  let n = 0
  let cwd: string | null = null
  let first = ''
  let last = ''
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let e: Entry
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (e.cwd && !cwd) cwd = e.cwd
    if (e.timestamp) {
      if (!first || e.timestamp < first) first = e.timestamp
      if (e.timestamp > last) last = e.timestamp
    }
    const m = e.message
    if (e.type !== 'assistant' || !m?.usage || !m.model) continue
    byId.set(m.id ?? `anon-${n++}`, { model: m.model, usage: m.usage })
  }
  if (byId.size === 0) return null

  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const models = new Set<string>()
  const unpriced = new Set<string>()
  let usd = 0
  for (const { model, usage } of byId.values()) {
    models.add(model)
    tokens.input += usage.input_tokens ?? 0
    tokens.output += usage.output_tokens ?? 0
    tokens.cacheRead += usage.cache_read_input_tokens ?? 0
    tokens.cacheWrite += usage.cache_creation_input_tokens ?? 0
    const p = priceFor(prices, model)
    if (p) usd += usageUsd(usage, p)
    else unpriced.add(model)
  }
  return {
    sessionId: meta.sessionId,
    project: meta.project,
    repoPath: cwd,
    startedAt: first,
    endedAt: last,
    models: [...models],
    tokens,
    usd,
    unpriced: [...unpriced],
  }
}

/** Scan the projects dir (one subdir per project, top-level .jsonl only so sidechains are skipped). */
export async function scanSessions(projectsDir: string, prices: PriceTable): Promise<SessionCost[]> {
  const out: SessionCost[] = []
  let projects: string[]
  try {
    projects = await readdir(projectsDir)
  } catch {
    return out
  }
  for (const project of projects) {
    let files: string[]
    try {
      files = (await readdir(join(projectsDir, project))).filter((f) => f.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const f of files) {
      const text = await readFile(join(projectsDir, project, f), 'utf8')
      const s = costOfTranscript(text, prices, { sessionId: f.replace(/\.jsonl$/, ''), project })
      if (s) out.push(s)
    }
  }
  return out.sort((a, b) => b.endedAt.localeCompare(a.endedAt))
}
