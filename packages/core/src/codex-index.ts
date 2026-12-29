import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { basename, join } from 'node:path'
import { lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { digest, isObj } from '../../bridge/src/index.js'
import { assertVersion, directories, localPath, mkdir, publish, readRegular, syncParent } from './snapshot-io.js'
import type { SnapshotContext } from './snapshot.js'
import type { Homes } from './paths.js'
import type { Readback } from './codex-client.js'

export interface ThreadRecord extends Readback {
  title: string
  created: string
  updated: string
  cliVersion: string
  firstUserText: string
  provider: string
}

interface Delivery {
  id: string
  fingerprint: string
}
interface IndexJournal {
  dbName: string
  createdDb: boolean
  pristineHash?: string
  dbHash?: string
  phase: 'initializing' | 'prepared' | 'ready' | 'undoing' | 'undone'
  entries: Delivery[]
  appendix?: { original: string | null, start: number, length: number, digest: string }
}
const schema = /^state_(\d+)\.sqlite$/

export function stateDatabases(dir: string) {
  if (!directories(localPath(dir))) return []
  return readdirSync(dir, { withFileTypes: true }).filter(item => item.isFile() && schema.test(item.name))
    .map(item => item.name).sort((a, b) => Number(schema.exec(b)?.[1]) - Number(schema.exec(a)?.[1]))
}

function safeDatabase(path: string) {
  if (!schema.test(basename(path))) throw Error('Not a versioned Codex database')
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const st = lstatSync(path + suffix, { throwIfNoEntry: false })
    if (st && (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)) throw Error('Unsafe SQLite file or sidecar')
  }
}

function open(path: string, readOnly = false) {
  safeDatabase(path)
  if (!lstatSync(path, { throwIfNoEntry: false })) throw Error('Missing Codex index')
  const db = new DatabaseSync(path, { readOnly, timeout: 120, allowExtension: false })
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
  return db
}

async function begin(db: DatabaseSync) {
  for (let attempt = 0; ; attempt++) {
    try { db.exec('BEGIN IMMEDIATE'); return }
    catch (err) {
      const code = (err as { errcode?: number }).errcode
      if (code !== 5 && code !== 6) throw err
      if (attempt === 8) throw Error('Codex database still locked. Close any writer and retry.')
      await delay(Math.min(650, 40 * 2 ** attempt))
    }
  }
}

function rowHash(db: DatabaseSync, id: string): string | undefined {
  const stmt = db.prepare('SELECT * FROM threads WHERE id=?')
  stmt.setReadBigInts(true)
  const row = stmt.get(id)
  if (row) return digest(JSON.stringify(row, (_, value) => typeof value === 'bigint' ? value.toString() : value))
  return undefined
}

function insertThread(db: DatabaseSync, t: ThreadRecord): Delivery {
  const fields = new Map(db.prepare('PRAGMA table_info(threads)').all().map(row => [String(row.name), row]))
  for (const key of ['id', 'rollout_path', 'cwd', 'title', 'created_at', 'updated_at', 'source', 'model_provider']) {
    if (!fields.has(key)) throw Error('Unsupported Codex threads schema')
  }
  if (rowHash(db, t.id) || db.prepare('SELECT 1 FROM threads WHERE rollout_path=?').get(t.path)) {
    throw Error('Refusing to overwrite an existing Codex thread')
  }
  const start = Date.parse(t.created)
  const end = Date.parse(t.updated)
  const values: Record<string, SQLInputValue> = {
    id: t.id, rollout_path: t.path, cwd: t.cwd, title: t.title, name: t.title,
    cli_version: t.cliVersion, model_provider: t.provider, source: 'cli', originator: 'byeclaude-kit',
    created_at: Math.floor(start / 1000), updated_at: Math.floor(end / 1000),
    recency_at: Math.floor(end / 1000), created_at_ms: start, updated_at_ms: end, recency_at_ms: end,
    history_mode: 'legacy', has_user_event: 1, tokens_used: 0, archived: 0,
    first_user_message: t.firstUserText, preview: t.firstUserText.slice(0, 512),
    memory_mode: 'disabled', approval_mode: 'on-request', sandbox_policy: JSON.stringify({ type: 'read-only' }),
  }
  for (const [name, info] of fields) {
    if (info.notnull && info.dflt_value === null && !Object.hasOwn(values, name)) {
      throw Error('Unsupported required Codex index column')
    }
  }
  const names = Object.keys(values).filter(k => fields.has(k))
  db.prepare('INSERT INTO threads (' + names.join(',') + ') VALUES (' + names.map(() => '?').join(',') + ')')
    .run(...names.map(k => values[k]!))
  const fingerprint = rowHash(db, t.id)
  if (!fingerprint) throw Error('Codex index insert failed')
  return { id: t.id, fingerprint }
}

function noOtherNames(bytes: Buffer, entries: Delivery[]) {
  const ids = new Set(entries.map(entry => entry.id))
  for (const line of bytes.toString('utf8').split('\n')) {
    if (!line.trim()) continue
    let object: unknown
    try { object = JSON.parse(line) } catch { throw Error('Incomplete session_index.jsonl. Wait for Codex and retry.') }
    if (isObj(object) && ids.has(String(object.id))) throw Error('Existing or renamed Codex session')
  }
}

function appendNames(path: string, records: ThreadRecord[], journal: IndexJournal, save: () => void) {
  const existing = readRegular(path)
  const before = existing?.data ?? Buffer.alloc(0)
  noOtherNames(before, journal.entries)
  const data = records.map(t => JSON.stringify({ id: t.id, thread_name: t.title, updated_at: t.updated }) + '\n')
  const appendix = Buffer.from((before.length && before.at(-1) !== 10 ? '\n' : '') + data.join(''))
  journal.appendix = {
    original: existing?.hash ?? null, start: before.length, length: appendix.length, digest: digest(appendix),
  }
  journal.phase = 'prepared'
  save()
  publish(path, Buffer.concat([before, appendix]), existing?.hash ?? null, existing?.mode)
}

function withoutNames(path: string, journal: IndexJournal, apply: boolean) {
  const info = journal.appendix
  if (!info) return
  const current = readRegular(path)
  const bytes = current?.data ?? Buffer.alloc(0)
  if (journal.phase !== 'ready' && (current?.hash ?? null) === info.original) return
  const end = info.start + info.length
  if (digest(bytes.subarray(info.start, end)) !== info.digest) {
    if (journal.phase === 'undoing') { noOtherNames(bytes, journal.entries); return }
    throw Error('Session index changed since migration')
  }
  // Delete only the exact original span. Unrelated later sessions and their original bytes survive.
  const delimiter = info.start && bytes[info.start - 1] !== 10 && bytes.length > end ? Buffer.from('\n') : Buffer.alloc(0)
  const kept = Buffer.concat([bytes.subarray(0, info.start), delimiter, bytes.subarray(end)])
  noOtherNames(kept, journal.entries)
  if (!apply || !current) return
  if (!kept.length && info.original === null) {
    assertVersion(path, current.hash)
    unlinkSync(path)
    syncParent(path)
  } else {
    publish(path, kept, current.hash, current.mode)
  }
}

const nameIndex = (homes: Homes) => localPath(join(homes.codex, 'session_index.jsonl'))
function saveJournal(ctx: SnapshotContext, journal: IndexJournal) {
  ctx.saveMetadata({ ...(isObj(ctx.metadata) ? ctx.metadata : {}), codexIndex: journal })
}

export async function registerThreads(records: ThreadRecord[], homes: Homes, blankHome: string, ctx: SnapshotContext) {
  if (!records.length) return
  const name = stateDatabases(blankHome)[0]
  if (!name) throw Error('Codex did not initialize a compatible database')
  const dir = localPath(homes.sqlite)
  directories(dir, mkdir)
  const candidates = stateDatabases(dir)
  if (candidates.length && candidates[0] !== name) {
    throw Error('Installed Codex and existing state database versions differ. Use the matching CLI.')
  }
  const path = join(dir, name)
  safeDatabase(path)
  const journal: IndexJournal = { dbName: name, createdDb: !candidates.length, entries: [], phase: 'initializing' }
  const save = () => saveJournal(ctx, journal)
  if (!candidates.length) {
    // Never copy a live user's SQLite database. The source is a blank native store after clean shutdown.
    const template = join(blankHome, name)
    const fresh = open(template)
    try {
      fresh.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      if (fresh.prepare('SELECT 1 FROM threads LIMIT 1').get()) throw Error('Unexpected initialized threads')
    } finally { fresh.close() }
    const initial = readRegular(template)!
    journal.pristineHash = initial.hash
    save()
    publish(path, initial.data, null)
  } else save()
  const db = open(path)
  try {
    await begin(db)
    try {
      journal.entries = records.map(record => insertThread(db, record))
      appendNames(nameIndex(homes), records, journal, save)
      db.exec('COMMIT')
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw err
    }
    journal.phase = 'ready'
    save()
    for (const entry of journal.entries) {
      if (rowHash(db, entry.id) !== entry.fingerprint) throw Error('Codex thread changed after registration')
    }
    withoutNames(nameIndex(homes), journal, false)
  } finally { db.close() }
  if (journal.createdDb) { journal.dbHash = readRegular(path)?.hash; save() }
}

export async function undoThreads(homes: Homes, ctx: SnapshotContext, apply: boolean) {
  const metadata = ctx.metadata
  if (!isObj(metadata) || !isObj(metadata.codexIndex)) return
  const journal = metadata.codexIndex as unknown as IndexJournal
  if (!schema.test(journal.dbName) || !Array.isArray(journal.entries)) throw Error('Invalid Codex journal')
  if (journal.phase === 'undone') return
  const dir = localPath(homes.sqlite)
  const dbPath = join(dir, journal.dbName)
  const present = directories(dir) && lstatSync(dbPath, { throwIfNoEntry: false })
  if (!present) {
    if (journal.phase === 'ready') throw Error('Codex database disappeared')
    withoutNames(nameIndex(homes), journal, apply)
    return
  }
  if (journal.phase === 'initializing' && !journal.createdDb) return
  const db = open(dbPath, !apply)
  let isolated = false
  try {
    if (apply) await begin(db)
    for (const entry of journal.entries) {
      const current = rowHash(db, entry.id)
      if (!current && journal.phase !== 'ready') continue
      if (!current || current !== entry.fingerprint) throw Error('Codex thread changed since migration')
    }
    withoutNames(nameIndex(homes), journal, false)
    if (!apply) return
    // A later writer, a live WAL, or any change to the initial database rules out file deletion.
    const expected = journal.dbHash ?? journal.pristineHash
    isolated = journal.createdDb && !!expected && !lstatSync(dbPath + '-wal', { throwIfNoEntry: false })?.size
      && readRegular(dbPath)?.hash === expected
    journal.phase = 'undoing'
    saveJournal(ctx, journal)
    for (const entry of journal.entries) db.prepare('DELETE FROM threads WHERE id=?').run(entry.id)
    withoutNames(nameIndex(homes), journal, true)
    if (db.prepare('SELECT 1 FROM threads LIMIT 1').get()) isolated = false
    db.exec('COMMIT')
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
    db.close()
  }
  if (isolated && !['-wal', '-shm', '-journal'].some(s => lstatSync(dbPath + s, { throwIfNoEntry: false }))) {
    const file = readRegular(dbPath)
    if (file) {
      assertVersion(dbPath, file.hash)
      unlinkSync(dbPath)
      syncParent(dbPath)
    }
  }
  journal.phase = 'undone'
  saveJournal(ctx, journal)
}
