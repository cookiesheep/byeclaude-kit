import type { Database, Env, Statement } from './types.js'
import { GitHub, Retry, budget, day, freshness, upstream, type Proof } from './github-remote.js'
import { unseal } from './github-queue.js'

/** The two searches complement each other. Code Search can miss extensionless
 * LICENSE files, while READMEs can mention a license without adopting it. */
interface Shard {
  kind: 'readme' | 'license' | 'notice'
  min: number
  max: number
  page: number
}
const perPage = 50
const minute = 60000
const instant = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000', '')
function initial(now: number): Shard[] {
  return [
    { kind: 'readme', min: Date.UTC(2007, 0, 1) / 1000, max: Math.floor(now / 1000), page: 1 },
    { kind: 'license', min: 7200, max: 65536, page: 1 },
    { kind: 'notice', min: 7200, max: 65536, page: 1 },
  ]
}

function query(s: Shard) {
  if (s.kind === 'readme') {
    return '"MITNC-1.1" in:readme fork:false is:public created:' + instant(s.min) + '..' + instant(s.max)
  }
  const file = s.kind === 'license' ? 'LICENSE' : 'LicenseRef-MITNC-1.1.txt'
  return '"LicenseRef-MITNC-1.1" in:file filename:' + file + ' size:' + s.min + '..' + s.max
}

interface Sweep { cursor: string | null, next_search: number }
async function discover(client: GitHub, db: Database, state: Sweep, now: number) {
  if (!client.authenticated || state.next_search > now) return false
  const pending = await db.prepare('SELECT COUNT(*) AS n FROM github_candidates WHERE expires>?').bind(now)
    .first<{ n: number }>()
  if (pending && pending.n >= 100) return false
  const shards = state.cursor ? JSON.parse(state.cursor) as Shard[] : initial(now)
  const shard = shards.shift()!
  const page = await client.search(shard.kind === 'readme' ? 'repositories' : 'code', query(shard), shard.page, perPage)
  if ((page.total > 1000 || page.partial) && shard.min < shard.max) {
    const mid = Math.floor((shard.min + shard.max) / 2)
    shards.push({ ...shard, min: mid + 1, page: 1 }, { ...shard, max: mid, page: 1 })
  } else if (shard.page * perPage < Math.min(page.total, 1000)) {
    shards.push({ ...shard, page: shard.page + 1 })
  }
  // The queue and cursor advance together or neither does. A broad split may
  // rediscover earlier names; only recheck an existing repo when its refresh is due.
  const statements = page.candidates.map(({ repo, path }) => db.prepare(
    'INSERT INTO github_candidates (repo,path,due,expires) SELECT ?,?,?,? ' +
    'WHERE NOT EXISTS (SELECT 1 FROM github_repositories WHERE repo=?) ON CONFLICT(repo,path) DO NOTHING',
  ).bind(repo, path, now, now + 7 * day, repo))
  statements.push(db.prepare('UPDATE github_sweep SET cursor=?, next_search=? WHERE id=1')
    .bind(shards.length ? JSON.stringify(shards) : null, now + (shards.length ? minute : 3600000)))
  await db.batch(statements)
  return true
}

interface Job { repo: string, path: string, attempts: number, digest?: string, refresh?: boolean }
interface Submission { digest: string, payload: string, attempts: number }

async function pick(env: Env, now: number, count: number) {
  const db = env.DB
  const queue = await db.batch<Submission & Job>([
    db.prepare('SELECT digest,payload,attempts FROM github_requests WHERE due<=? AND expires>? ' +
      'ORDER BY due LIMIT ?').bind(now, now, count),
    db.prepare('SELECT repo,license_path AS path,0 AS attempts FROM github_repositories ' +
      'WHERE next_check<=? ORDER BY next_check LIMIT ?').bind(now, count),
    db.prepare('SELECT repo,path,attempts FROM github_candidates WHERE due<=? AND expires>? ' +
      'ORDER BY due LIMIT ?').bind(now, now, count),
  ])
  const manual: Job[] = []
  const expired: Statement[] = []
  for (const r of queue[0]!.results) {
    const repo = await unseal(env, r.digest, r.payload)
    if (repo && repo !== upstream) manual.push({ repo, digest: r.digest, attempts: r.attempts, path: '' })
    else expired.push(db.prepare('DELETE FROM github_requests WHERE digest=?').bind(r.digest))
  }
  if (manual.length || expired.length) {
    const previous = await db.batch<{ path: string }>([
      ...manual.map(r => db.prepare('SELECT license_path AS path FROM github_repositories WHERE repo=?').bind(r.repo)),
      ...expired,
    ])
    for (const [i, job] of manual.entries()) job.path = previous[i]!.results[0]?.path ?? ''
  }
  const refresh = queue[1]!.results.map(item => ({ ...item, refresh: true }))
  const candidates = queue[2]!.results
  const seen = new Set<string>()
  const jobs: Job[] = []
  // Reserve capacity for both verification and revocation under submission pressure.
  const streams = count <= 2 ? [refresh, manual, candidates] : [manual, refresh, candidates, refresh]
  while (streams.some(stream => stream.length)) {
    for (const stream of streams) {
      const next = stream.shift()
      if (!next || seen.has(next.repo.toLowerCase())) continue
      seen.add(next.repo.toLowerCase())
      jobs.push(next)
      if (jobs.length === count) return jobs
    }
  }
  return jobs
}

function record(db: Database, proof: Proof, now: number) {
  // Preserve first verification date by GitHub ID across renames. Never transfer
  // the original adoption time or stars when an unrelated repo takes over a slug.
  return [
    db.prepare('DELETE FROM github_repositories WHERE repo=? AND id<>?').bind(proof.repo, proof.id),
    db.prepare('INSERT INTO github_repositories (id,repo,stars,language,revision,license_path,declaration_path,' +
      'first_seen,verified_at,next_check) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET ' +
      'repo=excluded.repo,stars=excluded.stars,language=excluded.language,revision=excluded.revision,' +
      'license_path=excluded.license_path,declaration_path=excluded.declaration_path,verified_at=excluded.verified_at,' +
      'next_check=excluded.next_check')
      .bind(proof.id, proof.repo, proof.stars, proof.language, proof.commit, proof.licensePath,
        proof.declarationPath ?? null, now, now, now + day),
    db.prepare('DELETE FROM github_candidates WHERE repo=?').bind(proof.repo),
  ]
}

function conclude(db: Database, job: Job, proof: Proof | null | 'retire', now: number) {
  const statements: Statement[] = []
  if (proof === 'retire') {
    statements.push(db.prepare('DELETE FROM github_candidates WHERE repo=?').bind(job.repo),
      db.prepare('DELETE FROM github_repositories WHERE repo=?').bind(job.repo))
  } else if (proof) statements.push(...record(db, proof, now))
  else if (job.refresh || job.digest) {
    statements.push(db.prepare('DELETE FROM github_repositories WHERE repo=?').bind(job.repo))
  } else {
    statements.push(db.prepare('DELETE FROM github_candidates WHERE repo=? AND path=?').bind(job.repo, job.path))
  }
  if (job.digest) {
    // Drop the encrypted input immediately, retaining only an opaque short cooldown.
    statements.push(db.prepare("UPDATE github_requests SET payload='',expires=?,due=? WHERE digest=?")
      .bind(now + 3600000, now + 3600000, job.digest))
  }
  return statements
}

function failed(db: Database, job: Job, now: number) {
  const due = now + minute * Math.min(60, 5 * 2 ** Math.min(job.attempts, 4))
  if (job.digest) return db.prepare('UPDATE github_requests SET due=?,attempts=attempts+1 WHERE digest=?')
    .bind(due, job.digest)
  if (job.refresh) return db.prepare('UPDATE github_repositories SET next_check=? WHERE repo=?')
    .bind(now + 3600000, job.repo)
  return db.prepare('UPDATE github_candidates SET due=?,attempts=attempts+1 WHERE repo=? AND path=?')
    .bind(due, job.repo, job.path)
}

/** One lease per D1 database. No user input can synchronously issue GitHub requests.
 * At most one search, eight candidates, 41 external calls and eight D1 round
 * trips per five-minute cron. One more D1 batch expires HTTP rate buckets.
 * Without a token only two candidates are checked (48 REST requests/hour). */
export async function collect(env: Env) {
  const db = env.DB
  const now = Date.now()
  const lease = crypto.randomUUID()
  const token = await db.prepare('UPDATE github_sweep SET lease=?,leased_until=? WHERE id=1 AND leased_until<=? ' +
    'AND backoff<=? RETURNING cursor,next_search').bind(lease, now + 3 * minute, now, now).first<Sweep>()
  const result = { skipped: !token, searched: false, checked: 0, verified: 0, unavailable: 0, calls: 0 }
  if (!token) return result
  const client = new GitHub(env)
  let backoff = 0
  let lastScan: number | null = null
  try {
    await db.batch([
      db.prepare('DELETE FROM github_requests WHERE expires<=?').bind(now),
      db.prepare('DELETE FROM github_candidates WHERE expires<=?').bind(now),
      db.prepare('DELETE FROM github_repositories WHERE verified_at<=?').bind(now - freshness),
    ])
    try { result.searched = await discover(client, db, token, now) }
    catch (err) {
      if (!(err instanceof Retry)) throw err
      result.unavailable++
      backoff = err.waitUntil
      await db.prepare('UPDATE github_sweep SET next_search=? WHERE id=1')
        .bind(Math.max(now + 5 * minute, err.waitUntil)).run()
    }
    const jobs = backoff ? [] : await pick(env, now, client.authenticated ? 8 : 2)
    const changes: Statement[] = []
    for (const job of jobs) {
      if (client.calls > budget - 7 || Date.now() - now > 120000) break
      try {
        const proof = await client.verify(job.repo, job.path)
        changes.push(...conclude(db, job, proof, now))
        result.checked++
        if (proof && proof !== 'retire') result.verified++
      } catch (err) {
        if (!(err instanceof Retry)) throw err
        result.unavailable++
        changes.push(failed(db, job, now))
        if (err.waitUntil) { backoff = err.waitUntil; break }
      }
    }
    if (changes.length) await db.batch(changes)
    if (result.searched || result.checked) lastScan = now
    result.calls = client.calls
    return result
  } finally {
    await db.prepare('UPDATE github_sweep SET lease=NULL,leased_until=0,backoff=?,last_scan=COALESCE(?,last_scan) ' +
      'WHERE id=1 AND lease=?').bind(backoff, lastScan, lease).run()
  }
}
