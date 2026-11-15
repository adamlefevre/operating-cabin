import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Issue } from '../shared/types'

const run = promisify(execFile)

/** Runs a command and returns stdout. Injectable so tests never call the real `gh`. */
export type Exec = (cmd: string, args: string[]) => Promise<string>

export const realExec: Exec = async (cmd, args) => {
  const { stdout } = await run(cmd, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true })
  return stdout
}

interface GhIssue {
  number: number
  title: string
  url: string
  updatedAt: string
  labels: { name: string }[]
}

export function parseIssues(slug: string, json: string): Issue[] {
  return (JSON.parse(json) as GhIssue[]).map((i) => ({
    repo: slug,
    number: i.number,
    title: i.title,
    url: i.url,
    updatedAt: i.updatedAt,
    labels: i.labels.map((l) => l.name),
  }))
}

export async function fetchIssues(slug: string, exec: Exec = realExec, limit = 100): Promise<Issue[]> {
  const out = await exec('gh', [
    'issue', 'list', '-R', slug, '--state', 'open', '--limit', String(limit),
    '--json', 'number,title,url,updatedAt,labels',
  ])
  return parseIssues(slug, out)
}

/** Fetch every repo in parallel. One failing repo never hides the others. */
export async function fetchAllIssues(slugs: string[], exec: Exec = realExec) {
  const issues: Issue[] = []
  const errors: Record<string, string> = {}
  await Promise.all(
    slugs.map(async (slug) => {
      try {
        issues.push(...(await fetchIssues(slug, exec)))
      } catch (e) {
        errors[slug] = e instanceof Error ? e.message : String(e)
      }
    }),
  )
  issues.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { issues, errors }
}
