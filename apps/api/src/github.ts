import type { Env } from './types.js'
import { isRepositoryName } from './github-queue.js'
import { freshness } from './github-remote.js'

export { collect } from './github-collector.js'
export { enqueue, isRepositoryName } from './github-queue.js'

export interface Repo {
  repo: string
  stars: number
  language: string | null
  commit: string
  licensePath: string
  declarationPath?: string
  firstSeen: string
  verifiedAt: string
}

export interface Inventory {
  repositories: number
  stars: number
  languages: { language: string, count: number }[]
  latest: Repo[]
  lastScan: string | null
  incomplete: boolean
}

interface Row {
  repo: string
  stars: number
  language: string | null
  revision: string
  license_path: string
  declaration_path: string | null
  first_seen: number
  verified_at: number
}

function convert(row: Row): Repo {
  return { repo: row.repo, stars: row.stars, language: row.language, commit: row.revision,
    licensePath: row.license_path, ...(row.declaration_path ? { declarationPath: row.declaration_path } : {}),
    firstSeen: new Date(row.first_seen).toISOString(),
    verifiedAt: new Date(row.verified_at).toISOString() }
}

export async function repository({ DB }: Env, repo: string): Promise<Repo | null> {
  if (!isRepositoryName(repo)) return null
  const row = await DB.prepare('SELECT * FROM github_repositories WHERE repo=? AND verified_at>?')
    .bind(repo, Date.now() - freshness).first<Row>()
  return row ? convert(row) : null
}

export async function inventory({ DB }: Env): Promise<Inventory> {
  const since = Date.now() - freshness
  // A single D1 transaction keeps the totals, language breakdown and wall consistent.
  const data = await DB.batch([
    DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(stars),0) AS stars FROM github_repositories WHERE verified_at>?')
      .bind(since),
    DB.prepare("SELECT COALESCE(language,'Unknown') AS language, COUNT(*) AS count FROM github_repositories " +
      "WHERE verified_at>? GROUP BY COALESCE(language,'Unknown') ORDER BY count DESC, language").bind(since),
    DB.prepare('SELECT * FROM github_repositories WHERE verified_at>? ORDER BY first_seen DESC,id DESC LIMIT 24')
      .bind(since),
    DB.prepare('SELECT last_scan FROM github_sweep WHERE id=1'),
  ])
  const totals = data[0]!.results[0]!
  const last = data[3]!.results[0]?.last_scan
  return {
    repositories: Number(totals.n), stars: Number(totals.stars),
    languages: data[1]!.results.map(r => ({ language: String(r.language), count: Number(r.count) })),
    latest: data[2]!.results.map(r => convert(r as unknown as Row)),
    lastScan: typeof last === 'number' ? new Date(last).toISOString() : null,
    // GitHub search has visibility, indexing, ranking and truncation limits even
    // when an individual response reports incomplete_results=false.
    incomplete: true,
  }
}
