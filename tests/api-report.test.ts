import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalDatabase } from '../apps/api/local/database.js'
import { readJson } from '../apps/api/src/http.js'
import { expire, receiveBlock, receiveMigration, throttle, totals } from '../apps/api/src/report.js'
import type { Env } from '../apps/api/src/types.js'
import { reportPreview } from '../packages/cli/src/ticket.js'

const siteId = 'fixture-site'
const sample = () => ({ version: 1, batch: randomUUID(), sessions: 3, skills: 11 })
const event = () => ({ siteId, nonce: randomUUID(), timestamp: Date.now(), count: 1 })
const ip = '192.0.2.99'
const endpoint = 'https://reports.example'
const now = Date.parse('2026-01-01T12:01:10Z')
const minute = 60000
let db: LocalDatabase
let env: Env
let siteKey: string

function request(data: unknown, signature?: string, source = ip) {
  return new Request(endpoint + (signature ? '/v1/blocks' : '/v1/reports'), {
    method: 'POST', body: typeof data === 'string' ? data : JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': source,
      ...(signature ? { 'x-byeclaude-signature': signature } : {}) },
  })
}
function sign(data: unknown, key = siteKey) {
  const raw = typeof data === 'string' ? data : JSON.stringify(data)
  return createHmac('sha256', key).update(raw).digest('hex')
}
const send = (data: unknown) => receiveBlock(request(data, sign(data)), env)
const migrate = (data: unknown) => receiveMigration(request(data), env)
const rows = async (table: 'rate_buckets' | 'report_batches' | 'report_nonces') =>
  (await db.prepare('SELECT * FROM ' + table).all()).results

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  db = new LocalDatabase()
  siteKey = randomBytes(32).toString('hex')
  env = { DB: db, RATE_SECRET: randomUUID(), SITE_KEYS: JSON.stringify({ [siteId]: siteKey }) }
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

it('uses the exact CLI report shape without retaining the batch ID or per-batch counts', async () => {
  const batch = randomUUID()
  const preview = reportPreview({ sessions: 3, skills: 11, mcp: 55, memoryChars: 72, coveredLines: 80 }, batch, endpoint)
  const body = preview.body
  expect((await migrate(body)).status).toBe(201)
  expect((await migrate(body)).status).toBe(200)
  await expect(migrate({ ...body, sessions: 5 })).rejects.toMatchObject({ status: 409 })
  expect(await totals(db)).toEqual({ reports: { batches: 1, sessions: 3, skills: 11 }, blocks: { count: 0 } })
  const stored = await rows('report_batches')
  expect(stored).toEqual([{ digest: expect.stringMatching(/^[\da-f]{64}$/), payload: expect.any(String), claim: expect.any(String) }])
  const records = JSON.stringify([stored, await rows('rate_buckets')])
  for (const value of [batch, ip, env.RATE_SECRET!, 'sessions', 'skills']) expect(records).not.toContain(value)
})

it('serializes competing claims and rejects a concurrent conflicting body', async () => {
  const payload = sample()
  const first = await Promise.all(Array.from({ length: 4 }, () => migrate(payload)))
  expect(first.map(r => r.status).sort()).toEqual([200, 200, 200, 201])
  const second = sample()
  const sameBatch = await Promise.allSettled([migrate(second), migrate({ ...second, skills: 15 })])
  expect(sameBatch.filter(s => s.status === 'fulfilled')).toHaveLength(1)
  expect(sameBatch.find(s => s.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
  const data = await totals(db)
  expect(data.reports).toMatchObject({ batches: 2, sessions: 6 })
  expect([22, 26]).toContain(data.reports.skills)
})

it('never commits an idempotency marker when the aggregate row is missing', async () => {
  const payload = sample()
  const siteEvent = event()
  await db.prepare('DELETE FROM report_totals').run()
  await expect(migrate(payload)).rejects.toThrow('Missing batch marker')
  await expect(send(siteEvent)).rejects.toThrow('Missing event marker')
  expect(await rows('report_batches')).toHaveLength(0)
  expect(await rows('report_nonces')).toHaveLength(0)
  await db.prepare('INSERT INTO report_totals(id) VALUES (1)').run()
  expect((await migrate(payload)).status).toBe(201)
  expect((await send(siteEvent)).status).toBe(201)
})

it('rolls back the marker if totals fail and permits an exact retry', async () => {
  const payload = sample()
  await db.prepare('UPDATE report_totals SET batches=9007199254740991').run()
  await expect(migrate(payload)).rejects.toThrow()
  expect(await rows('report_batches')).toHaveLength(0)
  await db.prepare('UPDATE report_totals SET batches=0').run()
  expect((await migrate(payload)).status).toBe(201)
  expect((await totals(db)).reports).toEqual({ batches: 1, sessions: 3, skills: 11 })
})

it('limits voluntary batches by window, ignores spoofed forwarding and does not reject an accepted retry', async () => {
  const payload = sample()
  await migrate(payload)
  for (let i = 1; i < 6; i++) await migrate(sample())
  const spoofed = request(sample())
  spoofed.headers.set('X-Forwarded-For', '198.51.100.1')
  await expect(receiveMigration(spoofed, env)).rejects.toMatchObject({ status: 429, headers: { 'Retry-After': '3530' } })
  expect((await migrate(payload)).status).toBe(200)
  const first = (await rows('rate_buckets')).map(x => x.digest)
  vi.setSystemTime(now + 60 * minute)
  await expire(db)
  expect(await rows('rate_buckets')).toHaveLength(0)
  await migrate(sample())
  for (const row of await rows('rate_buckets')) expect(first).not.toContain(row.digest)
  expect((await totals(db)).reports.batches).toBe(7)
})

it('bounds global queue traffic even across different sources', async () => {
  for (let i = 1; i <= 60; i++) await throttle(request(sample(), undefined, '192.0.2.' + i), env, 'enqueue')
  await expect(throttle(request(sample()), env, 'enqueue')).rejects.toMatchObject({ status: 429 })
  vi.setSystemTime(now + minute)
  await expect(throttle(request(sample()), env, 'enqueue')).resolves.toBeUndefined()
})

const badReports = [
  { version: 2 }, { version: '1' }, { sessions: '11' }, { sessions: -1 }, { sessions: 1.25 },
  { sessions: 10001 }, { skills: 1001 }, { skills: -1 }, { skills: null }, { skills: false },
  { sessions: 0, skills: 0 }, { skills: [] }, { batch: 'account' }, { batch: 'A' + randomUUID().slice(1) },
  { project: 'not accepted' }, { batch: undefined }, { batch: '0'.repeat(36) },
]
it.each(badReports.map((bad, i) => ({ bad, i })))('fails closed on invalid self-report case $i', async ({ bad }) => {
  await expect(migrate({ ...sample(), ...bad })).rejects.toMatchObject({ status: 400 })
  expect(await rows('report_batches')).toHaveLength(0)
  expect(await rows('rate_buckets')).toHaveLength(0)
})
it('rejects malformed, ambiguous and oversized request bodies before storing anything', async () => {
  const valid = JSON.stringify(sample())
  for (const data of [null, [], false, '{}', '{"bad":', valid.replace('"skills":11', '"skills":4,"skills":11'),
    valid.replace('skills','\\u0073kills'), valid.replace(':11', ':11.00')]) {
    await expect(migrate(data)).rejects.toMatchObject({ status: 400 })
  }
  await expect(migrate(valid + ' '.repeat(1024))).rejects.toMatchObject({ status: 413 })
  const encoded = request(valid)
  encoded.headers.set('Content-Encoding', 'gzip')
  await expect(readJson(encoded)).rejects.toMatchObject({ status: 415 })
  const length = request(valid)
  length.headers.set('Content-Length', '20000')
  await expect(readJson(length)).rejects.toMatchObject({ status: 413 })
  length.headers.set('Content-Length', '1')
  await expect(readJson(length)).rejects.toMatchObject({ status: 400 })
  const malformed = new Request(endpoint, { method: 'POST', body: Uint8Array.of(0xff, 0x00),
    headers: { 'Content-Type': 'application/json' } })
  await expect(readJson(malformed)).rejects.toMatchObject({ status: 400 })
  expect(await rows('report_batches')).toHaveLength(0)
})

it('accepts only bounded exact signed events using a fresh nonce and never stores site IDs', async () => {
  const payload = event()
  const body = JSON.stringify(payload, null, 2)
  await expect(receiveBlock(request(body, sign(payload)), env)).rejects.toMatchObject({ status: 403 })
  expect((await send(body)).status).toBe(201)
  await expect(send(payload)).rejects.toMatchObject({ status: 409 })
  const competitor = event()
  const verdicts = await Promise.allSettled(Array.from({ length: 3 }, () => send(competitor)))
  expect(verdicts.filter(v => v.status === 'fulfilled')).toHaveLength(1)
  const records = JSON.stringify([await rows('report_nonces'), await rows('rate_buckets')])
  for (const value of [payload.nonce, siteId, ip, siteKey, sign(payload)]) expect(records).not.toContain(value)
  expect(await totals(db)).toEqual({ reports: { batches: 0, sessions: 0, skills: 0 }, blocks: { count: 2 } })
})

it('keeps a signed event through both ends of the replay window, then expires only its nonce', async () => {
  const payload = { ...event(), timestamp: now + 5 * minute }
  await send(payload)
  vi.setSystemTime(now + 10 * minute)
  await expire(db)
  await expect(send(payload)).rejects.toMatchObject({ status: 409 })
  vi.setSystemTime(now + 10 * minute + 1)
  await expire(db)
  expect(await rows('report_nonces')).toHaveLength(0)
  await expect(send(payload)).rejects.toMatchObject({ status: 400 })
  expect((await totals(db)).blocks.count).toBe(1)
})

it('authenticates the claimed issuer and separates its nonce and quota from other trusted sites', async () => {
  const other = 'other-site'
  const key2 = randomUUID()
  env.SITE_KEYS = JSON.stringify({ [siteId]: siteKey, [other]: key2 })
  const payload = event()
  const alternate = { ...payload, siteId: other }
  await send(payload)
  await expect(send(alternate)).rejects.toMatchObject({ status: 403 })
  await expect(send({ ...payload, siteId: '__proto__' })).rejects.toMatchObject({ status: 403 })
  await expect(send({ ...payload, siteId: 'toString' })).rejects.toMatchObject({ status: 403 })
  await db.prepare('UPDATE rate_buckets SET used=300').run()
  await expect(send(event())).rejects.toMatchObject({ status: 429 })
  expect((await receiveBlock(request(alternate, sign(alternate, key2)), env)).status).toBe(201)
  expect((await totals(db)).blocks.count).toBe(2)
})

it('denies malformed, unsigned and stale site events, including callers trying to report a multiplier', async () => {
  const payload = event()
  for (const bad of [
    { count: 2 }, { count: '1' }, { count: 0 }, { nonce: 'fake' }, { nonce: undefined }, { timestamp: 'x' },
    { timestamp: now - 5 * minute - 1 }, { timestamp: now + 5 * minute + 1 }, { url: endpoint }, { siteId: 'short' },
  ]) await expect(send({ ...payload, ...bad })).rejects.toMatchObject({ status: 400 })
  await expect(receiveBlock(request(payload), env)).rejects.toMatchObject({ status: 403 })
  await expect(receiveBlock(request(payload, 'A' + sign(payload).slice(1)), env)).rejects.toMatchObject({ status: 403 })
  await expect(receiveBlock(request(payload, sign(payload).slice(1)), env)).rejects.toMatchObject({ status: 403 })
  expect(await rows('report_nonces')).toHaveLength(0)
  expect(await rows('rate_buckets')).toHaveLength(0)
})

it('fails closed without configured secrets and does not mutate public counts', async () => {
  env.RATE_SECRET = undefined
  await expect(migrate(sample())).rejects.toMatchObject({ status: 503 })
  await expect(send(event())).rejects.toMatchObject({ status: 503 })
  env.SITE_KEYS = undefined
  await expect(send(event())).rejects.toMatchObject({ status: 503 })
  expect((await totals(db)).reports.batches).toBe(0)
  expect((await totals(db)).blocks.count).toBe(0)
})

it('enforces local D1 transaction isolation including rollback and foreign statements', async () => {
  const other = new LocalDatabase()
  try {
    await expect(db.batch([db.prepare('UPDATE report_totals SET sessions=8'), other.prepare('SELECT 1')]))
      .rejects.toThrow('another database')
    expect((await totals(db)).reports.sessions).toBe(0)
    expect(await db.prepare('SELECT 1 WHERE 0').first()).toBeNull()
  } finally { other.close() }
})
