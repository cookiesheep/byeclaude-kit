import { randomUUID } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  assertVersion, digest, directories, key, localPath, mkdir, protect, publish, readRegular,
  removeIfEmpty, scope, scratchId, SnapshotConflict, syncParent, temporary, within, writeNew,
} from './snapshot-io.js'
import {
  folder, intentWriter, listSnapshots, load, locked, save, store, type Entry, type FileDiff, type Journal,
} from './snapshot-journal.js'

export { SnapshotConflict, listSnapshots }
export type { FileDiff, SnapshotInfo } from './snapshot-journal.js'

export interface FileChange {
  path: string
  data: string | Uint8Array
  kind?: string
  /** null requires absence. A digest guards a target read while constructing the plan. */
  beforeHash?: string | null
  mode?: number
}
export interface SnapshotContext {
  readonly id: string
  readonly metadata: unknown
  /** Persist external write intent *before* modifying another store. */
  saveMetadata(value: unknown): void
}
type Hook = (context: SnapshotContext) => void | Promise<void>
export interface SnapshotOptions {
  stateDir: string
  roots: readonly string[]
  dryRun?: boolean
  metadata?: unknown
  /** Optional scoped effect, such as registering and reading back a native session. */
  afterWrite?: Hook
  /** Compensate a failed afterWrite. Must be safe to call on a partially applied effect. */
  rollback?: Hook
  /** Check external versions during both dry-run and real revert. Must be read-only. */
  validateRevert?: Hook
  /** Undo external effects for a committed or interrupted transaction. Must be idempotent. */
  beforeRevert?: Hook
}
export interface SnapshotResult {
  id: string | null
  files: FileDiff[]
  changed: number
  unchanged: number
  dryRun: boolean
}

const publicDiff = (f: FileDiff): FileDiff => ({
  path: f.path, kind: f.kind, operation: f.operation, beforeHash: f.beforeHash,
  afterHash: f.afterHash, beforeBytes: f.beforeBytes, afterBytes: f.afterBytes,
})
function result(files: FileDiff[], unchanged: number, dryRun: boolean, id: string | null = null): SnapshotResult {
  return { id, files: files.map(publicDiff), changed: files.length, unchanged, dryRun }
}
export function planFile(path: string, data: string | Uint8Array, kind = 'file', mode?: number,
  roots?: readonly string[],
): FileChange {
  const target = roots ? scope(roots).projectPath(path) : localPath(path)
  const beforeHash = readRegular(target)?.hash ?? null
  return { path: target, data, kind, mode, beforeHash }
}

function resolveScope(options: SnapshotOptions) {
  const allowed = scope(options.roots)
  const reserved = store(options.stateDir)
  const target = (input: string) => {
    const path = allowed.projectPath(input)
    if (within(reserved, path) || within(path, reserved) || allowed.directories.some(root => key(root) === key(path))) {
      throw Error('Target collides with a snapshot root or private transaction storage')
    }
    return path
  }
  return { allowed: allowed.directories, target }
}

function prepare(changes: readonly FileChange[], options: SnapshotOptions) {
  const { allowed, target } = resolveScope(options)
  const seen = new Map<string, { hash: string, mode?: number, before?: string | null }>()
  const files: Entry[] = []
  const blobs: { data: Buffer, before?: Buffer }[] = []
  let unchanged = 0
  for (const change of changes) {
    const path = target(change.path)
    const data = Buffer.from(change.data)
    const afterHash = digest(data)
    const mode = change.mode
    if (mode !== undefined && (!Number.isInteger(mode) || mode < 0 || mode > 0o777 || !(mode & 0o400))) {
      throw Error('Invalid snapshot file mode')
    }
    const duplicate = seen.get(key(path))
    if (duplicate) {
      if (duplicate.hash !== afterHash || duplicate.mode !== mode || duplicate.before !== change.beforeHash) {
        throw new SnapshotConflict('Competing changes for one target')
      }
      continue
    }
    seen.set(key(path), { hash: afterHash, mode, before: change.beforeHash })
    const old = readRegular(path)
    if (old && old.links > 1) throw new SnapshotConflict('Refusing a multiply-linked target')
    const beforeHash = old?.hash ?? null
    const afterMode = mode ?? old?.mode ?? 0o600
    if (beforeHash === afterHash && (process.platform === 'win32' || old?.mode === afterMode)) {
      unchanged++
      continue
    }
    if (change.beforeHash !== undefined && change.beforeHash !== beforeHash) {
      throw new SnapshotConflict('Stale file plan. Rebuild the preview before applying.')
    }
    files.push({
      path, kind: change.kind ?? 'file', operation: old ? 'modify' : 'create',
      beforeHash, afterHash, beforeBytes: old?.data.length ?? 0, afterBytes: data.length,
      beforeMode: old?.mode, afterMode,
    })
    blobs.push({ data, before: old?.data })
  }
  for (const path of seen.keys()) {
    for (let p = dirname(path); p !== dirname(p); p = dirname(p)) {
      if (seen.has(key(p))) throw new SnapshotConflict('A planned file shadows another target')
    }
  }
  return { allowed, files, blobs, unchanged }
}

export function previewChanges(changes: readonly FileChange[], options: SnapshotOptions): SnapshotResult {
  const { files, unchanged } = prepare(changes, options)
  return result(files, unchanged, true)
}

function serializable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null))
}

async function invoke(dir: string, journal: Journal, callback?: Hook, readOnly = false) {
  if (!callback) return
  let active = true
  const ctx: SnapshotContext = {
    id: journal.id,
    get metadata() { return serializable(journal.metadata) },
    saveMetadata(value) {
      if (readOnly || !active) throw Error('This snapshot is read-only')
      journal.metadata = serializable(value)
      save(dir, journal)
    },
  }
  try { await callback(ctx) } finally { active = false }
}

function checkPaths(journal: Journal, options: SnapshotOptions) {
  const { allowed, target } = resolveScope(options)
  for (const file of journal.files) {
    if (key(file.path) !== key(target(file.path))) throw Error('Snapshot target alias changed')
  }
  for (const path of journal.createdDirs) {
    if (!allowed.some(root => within(root, path)) || !journal.files.some(f => within(path, dirname(f.path)))) {
      throw Error('Unsafe snapshot directory record')
    }
  }
}

function checkFile(dir: string, journal: Journal, index: number) {
  const file = journal.files[index]!
  const current = readRegular(file.path)
  const partial = journal.status !== 'committed'
  const scratch = temporary(file.path, scratchId(journal.id, index))
  const temp = readRegular(scratch)
  if (temp && (!partial || (temp.hash !== file.beforeHash && temp.hash !== file.afterHash))) {
    throw new SnapshotConflict('Unexpected transaction scratch file')
  }
  const hash = current?.hash ?? null
  const match = (mode: number | undefined) => process.platform === 'win32' || current?.mode === mode
  if (partial && hash === file.beforeHash && match(file.beforeMode)) return { scratch: temp ? scratch : null }
  if (hash !== file.afterHash || !match(file.afterMode) || (current && current.links > (temp ? 2 : 1))) {
    throw new SnapshotConflict('A target was edited or removed after migration. Nothing will be overwritten.')
  }
  if (file.beforeHash !== null) {
    const backup = readRegular(join(dir, index + '.before'))
    if (!backup || backup.links !== 1 || backup.hash !== file.beforeHash || backup.data.length !== file.beforeBytes) {
      throw new SnapshotConflict('A snapshot backup failed its integrity check')
    }
  }
  const diff: FileDiff = {
    path: file.path, kind: file.kind, operation: file.beforeHash === null ? 'delete' : 'restore',
    beforeHash: file.afterHash, afterHash: file.beforeHash, beforeBytes: file.afterBytes, afterBytes: file.beforeBytes,
  }
  return { diff, scratch: temp ? scratch : null }
}

function reversePlan(dir: string, journal: Journal, options: SnapshotOptions) {
  checkPaths(journal, options)
  const files: FileDiff[] = []
  for (let i = journal.attempted - 1; i >= 0; i--) {
    const { diff } = checkFile(dir, journal, i)
    if (diff) files.push(diff)
  }
  return result(files, journal.files.length - files.length, !!options.dryRun, journal.id)
}

function restoreFile(dir: string, journal: Journal, index: number) {
  const { diff, scratch } = checkFile(dir, journal, index)
  if (scratch) unlinkSync(scratch)
  if (!diff) return
  const file = journal.files[index]!
  if (file.beforeHash === null) {
    assertVersion(file.path, file.afterHash, file.afterMode)
    unlinkSync(file.path)
    syncParent(file.path)
  } else {
    const backup = readRegular(join(dir, index + '.before'))
    if (backup?.hash !== file.beforeHash) throw new SnapshotConflict('Snapshot backup changed')
    publish(file.path, backup.data, file.afterHash, file.beforeMode, scratchId(journal.id, index), file.afterMode)
  }
  assertVersion(file.path, file.beforeHash, file.beforeMode)
}

function cleanup(journal: Journal) {
  for (const path of [...journal.createdDirs].sort((a, b) => b.length - a.length)) removeIfEmpty(path)
}

async function compensate(dir: string, journal: Journal, options: SnapshotOptions, failure: unknown): Promise<never> {
  const errors: unknown[] = []
  if (journal.external) {
    try {
      await invoke(dir, journal, options.rollback ?? options.beforeRevert)
      journal.external = false
    } catch (err) { errors.push(err) }
  }
  // A conflicting file must never prevent other still-owned files from being rolled back.
  for (let i = journal.attempted - 1; i >= 0; i--) {
    try { restoreFile(dir, journal, i) } catch (err) { errors.push(err) }
  }
  try { cleanup(journal) } catch (err) { errors.push(err) }
  journal.status = errors.length ? 'pending' : 'rolled-back'
  try { save(dir, journal) } catch (err) { errors.push(err) }
  if (errors.length) {
    throw new AggregateError([failure, ...errors], 'Partial rollback. Inspect pending snapshot ' + journal.id)
  }
  throw failure
}

export async function applyChanges(changes: readonly FileChange[], options: SnapshotOptions): Promise<SnapshotResult> {
  const { files, blobs, unchanged, allowed } = prepare(changes, options)
  if (options.dryRun || !files.length) return result(files, unchanged, !!options.dryRun)
  return locked(options.stateDir, async () => {
    const pending = listSnapshots(options.stateDir).find(s => s.status === 'pending' || s.status === 'reverting')
    if (pending) throw new SnapshotConflict('Recover interrupted snapshot ' + pending.id + ' before applying')
    const journal: Journal = {
      id: randomUUID(), createdAt: new Date().toISOString(), status: 'pending', roots: allowed,
      metadata: serializable(options.metadata), files, attempted: 0, createdDirs: [], external: false,
    }
    const dir = folder(options.stateDir, journal.id)
    if (!mkdir(dir)) throw Error('Duplicate transaction identifier')
    syncParent(dir)
    save(dir, journal)
    try {
      const writer = intentWriter(dir, journal)
      try {
        for (const [i, file] of files.entries()) {
          assertVersion(file.path, file.beforeHash, file.beforeMode)
          const before = blobs[i]!.before
          if (before) {
            const backup = join(dir, i + '.before')
            writeNew(backup, before)
            assertVersion(backup, file.beforeHash, 0o600)
          }
        }
        for (const [i, file] of files.entries()) {
          directories(dirname(file.path), p => {
            if (!allowed.some(root => within(root, p))) throw Error('Parent directory is outside the allowed roots')
            if (!mkdir(p)) return
            writer.record(p)
            if (dirname(p) === localPath(options.stateDir)) protect(p)
          })
          writer.record(i + 1)
          publish(file.path, blobs[i]!.data, file.beforeHash, file.afterMode, scratchId(journal.id, i), file.beforeMode)
          assertVersion(file.path, file.afterHash, file.afterMode)
        }
      } finally { writer.close() }
      if (options.afterWrite) {
        journal.external = !!(options.rollback || options.beforeRevert)
        save(dir, journal)
        await invoke(dir, journal, options.afterWrite)
      }
      for (const file of files) assertVersion(file.path, file.afterHash, file.afterMode)
      journal.status = 'committed'
      save(dir, journal)
      return result(files, unchanged, false, journal.id)
    } catch (err) {
      journal.status = 'pending'
      return compensate(dir, journal, options, err)
    }
  })
}

export async function revertSnapshot(id: string, options: SnapshotOptions): Promise<SnapshotResult> {
  const dir = folder(options.stateDir, id)
  const run = async () => {
    const journal = load(dir, id)
    if (journal.status === 'reverted' || journal.status === 'rolled-back') {
      return result([], journal.files.length, !!options.dryRun, id)
    }
    const plan = reversePlan(dir, journal, options)
    if (journal.external) await invoke(dir, journal, options.validateRevert, true)
    if (options.dryRun) return plan
    if (journal.external && !options.beforeRevert) throw Error('External state requires its rollback handler')
    journal.status = 'reverting'
    save(dir, journal)
    if (journal.external) {
      await invoke(dir, journal, options.beforeRevert)
      journal.external = false
      save(dir, journal)
      reversePlan(dir, journal, options)
    }
    for (let i = journal.attempted - 1; i >= 0; i--) restoreFile(dir, journal, i)
    cleanup(journal)
    journal.status = 'reverted'
    save(dir, journal)
    return plan
  }
  return options.dryRun ? run() : locked(options.stateDir, run)
}
