import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalDatabase } from '../apps/api/local/database.js'
import { freshness } from '../apps/api/src/github-remote.js'
import worker from '../apps/api/src/index.js'
import type { Env } from '../apps/api/src/types.js'
import { BOTS_CHECKED, BOTS_PREFIXES } from '../packages/shield/src/edge-snapshot.js'
import { guardSource } from '../packages/shield/src/edge-runtime.js'

const host = 'https://observatory.example'
const when = Date.parse(BOTS_CHECKED) + 1000
const submit = (data: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
})
const sample = () => ({ version: 1, batch: randomUUID(), sessions: 55, skills: 7 })
let env: Env
let db: LocalDatabase
const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(host + '/v1/' + path, init), env)
const queue = async () => (await db.prepare('SELECT * FROM github_requests').all()).results
const summary = async () => (await call('summary')).json()

beforeEach(() => {
  db = new LocalDatabase()
  env = { DB: db, RATE_SECRET: randomUUID() }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(when)
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('returns an empty inventory until verification and separates voluntary totals from trusted sites', async () => {
  const initial = await call('summary')
  expect(initial.status).toBe(200)
  expect(initial.headers.get('content-type')).toMatch(/application\/json/)
  expect(initial.headers.get('cache-control')).toContain('max-age=10')
  expect(initial.headers.get('x-content-type-options')).toBe('nosniff')
  expect(initial.headers.get('cross-origin-resource-policy')).toBe('same-origin')
  expect(initial.headers.get('access-control-allow-origin')).toBeNull()
  expect(await initial.json()).toEqual({
    asOf: new Date(when).toISOString(),
    github: { repositories: 0, stars: 0, languages: [], latest: [], lastScan: null, incomplete: true },
    reports: { batches: 0, sessions: 0, skills: 0 }, blocks: { count: 0 },
  })
  const payload = sample()
  const first = await call('reports', submit(payload))
  expect(first.status).toBe(201)
  expect(first.headers.get('cache-control')).toBe('no-store')
  expect(await first.json()).toEqual({ accepted: true, duplicate: false })
  expect((await call('reports', submit(payload))).status).toBe(200)
  expect((await call('reports', submit({ ...payload, skills: 8 }))).status).toBe(409)
  expect(await summary()).toMatchObject({
    github: { repositories: 0, stars: 0 }, reports: { batches: 1, sessions: 55, skills: 7 }, blocks: { count: 0 },
  })
})

it('matches a generated edge guard end to end and never forwards request metadata', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-guard-'))
  const file = join(dir, 'guard.mjs')
  const key = randomUUID()
  const siteId = 'signed-test-site'
  env.SITE_KEYS = JSON.stringify({ [siteId]: key })
  const pending: Promise<void>[] = []
  const sent: string[] = []
  const results: number[] = []
  const address = BOTS_PREFIXES[1].split('/')[0]!
  try {
    writeFileSync(file, guardSource({ blockSearch: true }))
    const { guard } = createRequire(import.meta.url)(file)
    const report = vi.fn(async (url: string, init: RequestInit) => {
      sent.push(String(init.body))
      const response = await worker.fetch(new Request(url, init), env)
      results.push(response.status)
      return response
    })
    vi.stubGlobal('fetch', report)
    const context = { waitUntil: (task: Promise<void>) => pending.push(task) }
    const run = (ua: string, ip: string | null) => guard(new Request('https://site.example/personal-note', {
      headers: { 'user-agent': ua },
    }), ip, { BYECLAUDE_REPORT_URL: host + '/v1/blocks', BYECLAUDE_SITE_ID: siteId, BYECLAUDE_SITE_SECRET: key }, context)
    expect(await run('ClaudeBot', null)).toBeNull()
    expect(await run('Other', address)).toBeNull()
    expect(await run('ClaudeBot', '192.0.2.24')).toBeNull()
    expect((await run('Claude-SearchBot', address)).status).toBe(403)
    expect(pending).toHaveLength(0)
    expect((await run('ClaudeBot', address)).status).toBe(403)
    await Promise.all(pending)
    expect(results).toEqual([201])
    expect(report).toHaveBeenCalledTimes(1)
    for (const privateValue of [key, address, 'personal-note', 'ClaudeBot']) expect(sent[0]).not.toContain(privateValue)
    const snapshot = await summary()
    expect(snapshot).toMatchObject({ reports: { batches: 0 }, blocks: { count: 1 } })
    expect(JSON.stringify(snapshot)).not.toContain(siteId)
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) }
})

it('keeps badge loads offline, coalesces queue writes and never substitutes a queue entry for verified metadata', async () => {
  const offline = vi.fn()
  vi.stubGlobal('fetch', offline)
  const repo = 'Example-Lab/Project.svg'
  const endpoint = 'badge/' + repo + '.svg'
  const head = await call(endpoint, { method: 'HEAD' })
  expect(head.status).toBe(200)
  expect(await head.text()).toBe('')
  expect(await queue()).toHaveLength(0)
  expect((await call('repo/' + repo)).status).toBe(404)
  const badge = await call(endpoint)
  expect(badge.headers.get('content-type')).toContain('image/svg+xml')
  expect(badge.headers.get('cache-control')).toContain('max-age=60')
  expect(badge.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
  expect(badge.headers.get('content-security-policy')).toContain("default-src 'none'")
  const text = await badge.text()
  expect(text).toContain('pending')
  expect(text).not.toContain('verified')
  expect(text).not.toContain(repo)
  expect((await call('repo/' + repo.toLowerCase(), { method: 'POST', headers: { Origin: host } })).status).toBe(202)
  const pending = await queue()
  expect(pending).toHaveLength(1)
  expect(JSON.stringify(pending).toLowerCase()).not.toContain(repo.toLowerCase())
  expect(await summary()).toMatchObject({ github: { repositories: 0, latest: [] } })
  expect(offline).not.toHaveBeenCalled()
})

it('only lights a badge and returns evidence for a fresh verified repository', async () => {
  const repo = 'verified-example/fixture'
  const revision = 'a'.repeat(40)
  await db.prepare('INSERT INTO github_repositories ' +
    '(id, repo, stars, language, revision, license_path, first_seen, verified_at, next_check) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(1, repo, 12, 'TypeScript', revision, 'src/LICENSE', when, when, when).run()
  const path = 'repo/' + repo
  const badge = 'badge/' + repo + '.svg'
  const data = await (await call(path)).json()
  const expected = { repo, stars: 12, language: 'TypeScript', commit: revision, licensePath: 'src/LICENSE',
    firstSeen: new Date(when).toISOString(), verifiedAt: new Date(when).toISOString() }
  expect(data).toEqual({ repository: expected })
  expect(await (await call(badge)).text()).toContain('>verified<')
  expect(await queue()).toHaveLength(0)
  expect(await summary()).toMatchObject({ github: { repositories: 1, stars: 12,
    latest: [expected], languages: [{ language: 'TypeScript', count: 1 }] } })
  vi.setSystemTime(when + freshness)
  expect((await call(path)).status).toBe(404)
  expect(await (await call(badge)).text()).toContain('pending')
  expect(await summary()).toMatchObject({ github: { repositories: 0, stars: 0, latest: [] } })
})

it('shares queue limits between manual requests and unsolicited badge fetches, returning a neutral badge on exhaustion', async () => {
  for (let i = 0; i < 8; i++) expect((await call('repo/lab/p' + i, { method: 'POST' })).status).toBe(202)
  const blocked = await call('repo/lab/p9', { method: 'POST' })
  expect(blocked.status).toBe(429)
  expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
  expect(await (await call('badge/lab/p10.svg')).text()).toContain('unknown')
  expect(await queue()).toHaveLength(8)
})

it('rejects malformed routes, path or query injection and cross-site submissions', async () => {
  for (const path of ['bad', 'badge/owner/bad', 'repo/evil/name/extra', 'repo/owner/bad%2fname',
    'repo/-invalid/name', 'badge/owner/%3Csvg%3E.svg', 'badge/example/.svg']) {
    expect((await call(path)).status).toBe(404)
  }
  expect((await call('summary?key=bad')).status).toBe(400)
  expect((await call('reports', { ...submit(sample()), headers: { Origin: 'https://other.example' } })).status).toBe(403)
  expect((await call('repo/owner/project', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
  expect((await call('repo/owner/project', submit({}))).status).toBe(400)
  expect((await call('reports', { method: 'POST', body: 'x' })).status).toBe(415)
  expect((await call('blocks', submit(sample()))).status).toBe(403)
  expect((await call('reports', submit({ ...sample(), title: 'private' }))).status).toBe(400)
  const wrong = await call('reports')
  expect(wrong.status).toBe(405)
  expect(wrong.headers.get('allow')).toBe('POST')
  expect((await call('summary', { method: 'POST' })).status).toBe(405)
  expect((await call('badge/owner/name.svg', { method: 'POST' })).status).toBe(405)
  expect((await call('repo/owner/name', { method: 'DELETE' })).status).toBe(405)
  expect(await queue()).toHaveLength(0)
})

it('maintains cumulative totals and idempotency across a file-backed restart and scheduled expiry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-store-'))
  const file = join(dir, 'counters.db')
  const offline = vi.fn()
  vi.stubGlobal('fetch', offline)
  const payload = sample()
  try {
    const original = new LocalDatabase(file)
    try {
      env.DB = original
      expect((await call('reports', submit(payload))).status).toBe(201)
    } finally { original.close() }
    const reopened = new LocalDatabase(file)
    try {
      env.DB = reopened
      vi.setSystemTime(when + 2 * 60 * 60 * 1000)
      await worker.scheduled({}, env)
      expect((await reopened.prepare('SELECT * FROM rate_buckets').all()).results).toHaveLength(0)
      expect((await call('reports', submit(payload))).status).toBe(200)
      expect(await summary()).toMatchObject({ reports: { batches: 1, sessions: 55, skills: 7 } })
      expect(offline).not.toHaveBeenCalled()
    } finally { reopened.close() }
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) }
})

it('does not leak runtime errors or return synthetic zeroes when the database is unavailable', async () => {
  env.RATE_SECRET = undefined
  expect((await call('repo/test/repo', { method: 'POST' })).status).toBe(503)
  expect(await (await call('badge/test/repo.svg')).text()).toContain('unknown')
  const marker = randomUUID()
  vi.spyOn(db, 'prepare').mockImplementation(() => { throw Error(marker) })
  const result = await call('summary')
  expect(result.status).toBe(503)
  expect(await result.json()).toEqual({ error: 'Service unavailable' })
  const head = await call('summary', { method: 'HEAD' })
  expect(head.status).toBe(503)
  expect(await head.text()).toBe('')
})
