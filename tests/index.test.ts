import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { registerThreads, stateDatabases, undoThreads, type ThreadRecord } from '../packages/core/src/codex-index.js'
import { resolveHomes, type Homes } from '../packages/core/src/paths.js'
import type { SnapshotContext } from '../packages/core/src/snapshot.js'

let h: Homes
let fixture: string
let dbFile: string
let idx: string
let rec: ThreadRecord
let ctx: SnapshotContext

function init(file: string, additional = '') {
  const db = new DatabaseSync(file)
  try {
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, cwd TEXT NOT NULL, title TEXT NOT NULL, rollout_path TEXT NOT NULL, ' +
      'source TEXT NOT NULL, model_provider TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, ' +
      'has_user_event INTEGER NOT NULL, history_mode TEXT NOT NULL, recency_at_ms INTEGER' + additional + ')')
  } finally { db.close() }
}
function count() {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try { return db.prepare('SELECT COUNT(*) n FROM threads').get()?.n } finally { db.close() }
}
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'codex-index-'))
  h = resolveHomes({ home, project: join(home, '项目'), env: {} })
  mkdirSync(h.codex)
  fixture = join(home, 'runtime')
  mkdirSync(fixture)
  init(join(fixture, 'state_27.sqlite'))
  dbFile = join(h.sqlite, 'state_27.sqlite')
  idx = join(h.codex, 'session_index.jsonl')
  rec = { id: randomUUID(), path: join(home, 'demo.jsonl'), title: '测试', relativePath: 'demo.jsonl',
    cwd: h.project, hash: '', expected: 1, cliVersion: '0.0.1', firstUserText: 'user', provider: 'test',
    created: '2020-01-01T00:00:04.000Z', updated: '2020-02-01T00:00:09.000Z' }
  let metadata: unknown = { kind: 'test' }
  ctx = { id: randomUUID(), get metadata() { return metadata }, saveMetadata(v) { metadata = structuredClone(v) } }
})
afterEach(() => rmSync(h.home, { recursive: true, force: true, maxRetries: 4 }))

it('bootstraps only with a native blank template, then restores empty state', async () => {
  await registerThreads([rec], h, fixture, ctx)
  expect(count()).toBe(1)
  expect(JSON.parse(readFileSync(idx, 'utf8')).thread_name).toBe('测试')
  await undoThreads(h, ctx, false)
  expect(count()).toBe(1)
  await undoThreads(h, ctx, true)
  expect(existsSync(dbFile)).toBe(true)
  expect(count()).toBe(0)
  expect(existsSync(idx)).toBe(false)
})

it('matches the highest complete version numerically, refuses mismatches and unknown required fields', async () => {
  init(join(h.sqlite, 'state_3.sqlite'))
  init(join(h.sqlite, 'state_100.sqlite'))
  expect(stateDatabases(h.sqlite)).toEqual(['state_100.sqlite', 'state_3.sqlite'])
  await expect(registerThreads([rec], h, fixture, ctx)).rejects.toThrow(/versions/)
  init(join(fixture, 'state_100.sqlite'))
  const db = new DatabaseSync(join(h.sqlite, 'state_100.sqlite'))
  db.exec('ALTER TABLE threads ADD COLUMN future TEXT NOT NULL')
  db.close()
  await expect(registerThreads([rec], h, fixture, ctx)).rejects.toThrow(/required/)
  expect(existsSync(idx)).toBe(false)
})

it('backs off under a real SQLite writer lock then succeeds without losing other rows or a no-newline index', async () => {
  init(dbFile)
  const owner = new DatabaseSync(dbFile)
  owner.exec('BEGIN IMMEDIATE')
  const bytes = '{"id":"elsewhere"}'
  writeFileSync(idx, bytes)
  const start = Date.now()
  const unlock = setTimeout(() => owner.exec('COMMIT'), 330)
  try {
    await registerThreads([rec], h, fixture, ctx)
    expect(Date.now() - start).toBeGreaterThanOrEqual(310)
    expect(count()).toBe(1)
    await undoThreads(h, ctx, true)
    expect(count()).toBe(0)
    expect(readFileSync(idx, 'utf8')).toBe(bytes)
  } finally { clearTimeout(unlock); owner.close() }
})

it('times out on a persistent lock without publishing a name or changing the database', async () => {
  init(dbFile)
  const owner = new DatabaseSync(dbFile)
  owner.exec('BEGIN IMMEDIATE')
  try {
    await expect(registerThreads([rec], h, fixture, ctx)).rejects.toThrow(/locked/)
    await undoThreads(h, ctx, true)
    expect(existsSync(idx)).toBe(false)
    expect(count()).toBe(0)
  } finally { owner.exec('ROLLBACK'); owner.close() }
}, 15000)

it('rolls back an entire batch on conflicting IDs, unfinished lines or index name collisions', async () => {
  init(dbFile)
  await expect(registerThreads([rec, rec], h, fixture, ctx)).rejects.toThrow(/existing/)
  expect(count()).toBe(0)
  for (const before of ['{"bad":', JSON.stringify({ id: rec.id })]) {
    writeFileSync(idx, before)
    await expect(registerThreads([rec], h, fixture, ctx)).rejects.toThrow()
    expect(count()).toBe(0)
    expect(readFileSync(idx, 'utf8')).toBe(before)
  }
})

it('protects edited database rows and post-migration title changes', async () => {
  init(dbFile)
  await registerThreads([rec], h, fixture, ctx)
  const original = readFileSync(idx)
  appendFileSync(idx, JSON.stringify({ id: rec.id, thread_name: 'manual' }) + '\n')
  await expect(undoThreads(h, ctx, false)).rejects.toThrow(/renamed/)
  writeFileSync(idx, original)
  const db = new DatabaseSync(dbFile)
  db.exec("UPDATE threads SET title = 'changed'")
  db.close()
  await expect(undoThreads(h, ctx, true)).rejects.toThrow(/changed/)
  expect(count()).toBe(1)
  expect(readFileSync(idx)).toStrictEqual(original)
})
