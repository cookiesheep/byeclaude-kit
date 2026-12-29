import { randomUUID } from 'node:crypto'
import {
  closeSync, fsyncSync, openSync, readdirSync, renameSync, unlinkSync, writeSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import {
  digest, directories, isCode, localPath, mkdir, protect, publish, readRegular, removeIfEmpty,
  SnapshotConflict, syncParent, writeNew,
} from './snapshot-io.js'

export interface FileDiff {
  path: string
  kind: string
  operation: 'create' | 'modify' | 'delete' | 'restore'
  beforeHash: string | null
  afterHash: string | null
  beforeBytes: number
  afterBytes: number
}
export interface SnapshotInfo {
  id: string
  createdAt: string
  status: 'pending' | 'committed' | 'reverting' | 'reverted' | 'rolled-back'
  metadata: unknown
  roots: string[]
  files: FileDiff[]
}
export interface Entry extends FileDiff {
  beforeMode?: number
  afterMode: number
  afterHash: string
}
export interface Journal extends SnapshotInfo {
  files: Entry[]
  createdDirs: string[]
  attempted: number
  external: boolean
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const hash = /^[a-f0-9]{64}$/
const ownerPattern = /^owner-([0-9]+)-[a-f0-9-]{36}$/
const validMode = (n: number | undefined) => Number.isInteger(n) && n! >= 0 && n! <= 0o777
const statuses = new Set(['pending', 'committed', 'reverting', 'reverted', 'rolled-back'])
export const store = (stateDir: string) => join(localPath(stateDir), 'transactions')
export function folder(stateDir: string, id: string) {
  if (!uuid.test(id)) throw Error('Invalid snapshot identifier')
  return join(store(stateDir), id)
}

function validate(m: Journal, id: string) {
  if (!m || m.id !== id || !statuses.has(m.status) || !Number.isFinite(Date.parse(m.createdAt)) ||
      !Array.isArray(m.files) || !Array.isArray(m.roots) || !m.roots.every(r => isAbsolute(r)) ||
      !Array.isArray(m.createdDirs) || !m.createdDirs.every(d => isAbsolute(d)) ||
      !Number.isSafeInteger(m.attempted) || m.attempted < 0 || m.attempted > m.files.length ||
      typeof m.external !== 'boolean') throw Error('Invalid snapshot manifest')
  for (const file of m.files) {
    if (!isAbsolute(file.path) || typeof file.kind !== 'string' || !hash.test(file.afterHash) ||
        !Number.isSafeInteger(file.beforeBytes) || !Number.isSafeInteger(file.afterBytes) ||
        !validMode(file.afterMode) || (file.beforeHash === null ? file.operation !== 'create' :
          file.operation !== 'modify' || !hash.test(file.beforeHash) || !validMode(file.beforeMode))) {
      throw Error('Invalid file metadata in snapshot')
    }
  }
}

function alive(pid: number) {
  try { process.kill(pid, 0) } catch (err) { return !isCode(err, 'ESRCH') }
  return true
}

// Publish a *non-empty* directory atomically. A stale owner's unique marker prevents a
// concurrent cleaner from releasing a later owner's lease at the same path.
function lease(base: string) {
  const token = 'owner-' + process.pid + '-' + randomUUID()
  const staging = join(base, '.claim-' + token)
  const current = join(base, '.locked')
  if (!mkdir(staging)) throw Error('Cannot prepare transaction lock')
  const remove = (dir: string, marker: string) => {
    if (!directories(dir)) return
    try { unlinkSync(join(dir, marker)) } catch (err) { if (!isCode(err, 'ENOENT')) throw err }
    removeIfEmpty(dir)
  }
  try {
    writeNew(join(staging, token), '')
    for (let tries = 0; tries < 3; tries++) {
      try {
        renameSync(staging, current)
        return () => remove(current, token)
      } catch (err) {
        if (!directories(current)) throw err
        const files = readdirSync(current)
        if (!files.length) {
          removeIfEmpty(current)
          continue
        }
        const marker = files[0]!
        const match = ownerPattern.exec(marker)
        if (files.length !== 1 || !match || alive(Number(match[1]))) break
        remove(current, marker)
      }
    }
    throw new SnapshotConflict('Another transaction is active')
  } catch (err) {
    remove(staging, token)
    throw err
  }
}

export async function locked<T>(stateDir: string, run: () => Promise<T>): Promise<T> {
  const state = localPath(stateDir)
  const base = store(state)
  directories(base, p => {
    if (mkdir(p) && p === state) protect(p)
  })
  protect(base)
  const release = lease(base)
  try { return await run() } finally { release() }
}

export function save(dir: string, journal: Journal) {
  const path = join(dir, 'manifest.json')
  const content = JSON.stringify(journal)
  const old = readRegular(path)
  publish(path, JSON.stringify({ version: 1, data: journal, sha256: digest(content) }), old?.hash ?? null)
}

// Write small ordered intents rather than rewriting the full manifest for every file.
// A torn final line cannot represent a published file because fsync precedes publication.
export function intentWriter(dir: string, journal: Journal) {
  const path = join(dir, 'intents')
  const fd = openSync(path, 'wx', 0o600)
  syncParent(path)
  return {
    record(item: string | number) {
      const bytes = Buffer.from(JSON.stringify(item) + '\n')
      if (writeSync(fd, bytes) !== bytes.length) throw Error('Incomplete transaction intent')
      fsyncSync(fd)
      if (typeof item === 'string') journal.createdDirs.push(item)
      else journal.attempted = item
    },
    close() { closeSync(fd) },
  }
}

export function load(dir: string, id: string) {
  const data = readRegular(join(dir, 'manifest.json'))
  if (!data) throw Error('Snapshot not found')
  const envelope = JSON.parse(data.data.toString('utf8'))
  const journal: Journal = envelope?.data
  if (envelope?.version !== 1 || !journal || digest(JSON.stringify(journal)) !== envelope.sha256) {
    throw Error('Corrupt snapshot manifest')
  }
  validate(journal, id)
  if (journal.status === 'pending') {
    const content = readRegular(join(dir, 'intents'))?.data.toString('utf8') ?? ''
    const created = new Set(journal.createdDirs)
    for (const line of content.slice(0, content.lastIndexOf('\n') + 1).split('\n')) {
      if (!line) continue
      const item: unknown = JSON.parse(line)
      if (typeof item === 'string' && isAbsolute(item)) created.add(item)
      else if (typeof item === 'number' && Number.isSafeInteger(item) && item > 0 && item <= journal.files.length) {
        journal.attempted = Math.max(journal.attempted, item)
      } else throw Error('Corrupt transaction intent')
    }
    journal.createdDirs = [...created]
  }
  return journal
}

export function listSnapshots(stateDir: string): SnapshotInfo[] {
  const base = store(stateDir)
  if (!directories(base)) return []
  const all: SnapshotInfo[] = []
  for (const id of readdirSync(base)) {
    if (!uuid.test(id)) continue
    const dir = folder(stateDir, id)
    // No target can have been written before the first manifest was published.
    if (!readRegular(join(dir, 'manifest.json'))) continue
    const { createdAt, status, metadata, roots, files } = load(dir, id)
    all.push({ id, createdAt, status, metadata, roots, files })
  }
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
