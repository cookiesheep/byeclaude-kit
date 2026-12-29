import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publish } from '../packages/core/src/snapshot-io.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  applyChanges, listSnapshots, planFile, previewChanges, revertSnapshot, SnapshotConflict,
  type SnapshotContext, type SnapshotOptions,
} from '../packages/core/src/snapshot.js'

const hash = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')
let root: string
let work: string
let state: string
let a: string
let b: string
let opts: SnapshotOptions
const original = Buffer.from([0xef, 0xbb, 0xbf, 0, 9, 32, 255, 13, 10])
const contents = (path: string) => readFileSync(path, 'utf8')
const stateFiles = () => readdirSync(state, { recursive: true }).map(String).sort()

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'bye-snapshot-')))
  state = join(root, 'private')
  work = join(root, 'workspace 空格')
  mkdirSync(work)
  a = join(work, 'existing')
  b = join(work, 'nested', 'child', 'new')
  writeFileSync(a, original, { mode: 0o750 })
  opts = { roots: [work, state], stateDir: state }
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))

it('previews exact bytes, versions and operations without creating state or calling hooks', async () => {
  const changes = [planFile(a, '测试', 'rule'), planFile(b, new Uint8Array([1, 2])), planFile(b, new Uint8Array([1, 2]))]
  const afterWrite = vi.fn()
  const preview = previewChanges(changes, opts)
  expect(preview).toMatchObject({ id: null, changed: 2, dryRun: true, files: [
    { operation: 'modify', path: a, kind: 'rule', beforeBytes: 9, afterBytes: 6, beforeHash: hash(original), afterHash: hash('测试') },
    { operation: 'create', path: b, beforeBytes: 0, afterBytes: 2, beforeHash: null },
  ] })
  expect(await applyChanges(changes, { ...opts, dryRun: true, afterWrite })).toStrictEqual(preview)
  expect(afterWrite).not.toHaveBeenCalled()
  expect(listSnapshots(state)).toEqual([])
  expect(existsSync(state)).toBe(false)
  expect(existsSync(b)).toBe(false)
  expect(readFileSync(a)).toStrictEqual(original)
})

it('protects backups and restores BOM, NUL, invalid UTF-8, empty files, original mode and nested folders', async () => {
  const empty = join(work, 'empty')
  writeFileSync(empty, '')
  const changes = [planFile(a, 'replacement'), planFile(empty, 'new'), planFile(b, 'first')]
  const mode = statSync(a).mode
  const result = await applyChanges(changes, opts)
  expect(result.changed).toBe(3)
  const id = result.id!
  const dir = join(state, 'transactions', id)
  expect(readFileSync(join(dir, '0.before'))).toStrictEqual(original)
  if (process.platform !== 'win32') {
    expect(statSync(dir).mode & 0o077).toBe(0)
    expect(statSync(join(dir, '0.before')).mode & 0o077).toBe(0)
  }
  expect(contents(a)).toBe('replacement')
  expect(statSync(a).mode).toBe(mode)
  expect(contents(b)).toBe('first')
  const before = stateFiles()
  expect(await applyChanges(changes, opts)).toMatchObject({ id: null, changed: 0, unchanged: 3 })
  expect(await revertSnapshot(id, { ...opts, dryRun: true })).toMatchObject({
    changed: 3, dryRun: true, files: [{ operation: 'delete' }, { operation: 'restore' }, { operation: 'restore' }],
  })
  expect(stateFiles()).toEqual(before)
  expect(contents(a)).toBe('replacement')
  expect(listSnapshots(state)[0]?.status).toBe('committed')
  await revertSnapshot(id, opts)
  expect(readFileSync(a)).toStrictEqual(original)
  expect(statSync(a).mode).toBe(mode)
  expect(statSync(empty).size).toBe(0)
  expect(existsSync(join(work, 'nested'))).toBe(false)
  expect(listSnapshots(state)[0]?.status).toBe('reverted')
  expect(await revertSnapshot(id, opts)).toMatchObject({ changed: 0, unchanged: 3 })
})

it('does not remove an unrelated file that appeared under a directory created by the transaction', async () => {
  const id = (await applyChanges([planFile(b, 'owned')], opts)).id!
  const extra = join(work, 'nested', 'notes')
  writeFileSync(extra, 'unrelated')
  await revertSnapshot(id, opts)
  expect(contents(extra)).toBe('unrelated')
  expect(existsSync(b)).toBe(false)
})

it('rejects stale or competing plans, target shadowing, and changes to the journal itself', async () => {
  const stale = planFile(a, 'new')
  writeFileSync(a, 'manually changed')
  await expect(applyChanges([planFile(b, 'other'), stale], opts)).rejects.toThrow(SnapshotConflict)
  await expect(applyChanges([planFile(b, 'one'), planFile(b, 'two')], opts)).rejects.toThrow(/Competing/)
  await expect(applyChanges([planFile(b, 'one'), planFile(join(b, 'child'), 'two')], opts)).rejects.toThrow(/shadows/)
  await expect(applyChanges([{ path: join(state, 'transactions', 'bad'), data: 'oops' }], opts)).rejects.toThrow(/collides/)
  expect(existsSync(b)).toBe(false)
  expect(existsSync(state)).toBe(false)
})

it.each(['modify', 'delete'])('refuses even a partial revert after a manual %s and checks before external effects', async operation => {
  const beforeRevert = vi.fn()
  const id = (await applyChanges([planFile(a, 'A'), planFile(b, 'B')], {
    ...opts, afterWrite() {}, rollback() {},
  })).id!
  if (operation === 'modify') writeFileSync(a, 'user edit')
  else unlinkSync(a)
  await expect(revertSnapshot(id, { ...opts, beforeRevert })).rejects.toThrow(SnapshotConflict)
  await expect(revertSnapshot(id, { ...opts, dryRun: true })).rejects.toThrow(SnapshotConflict)
  expect(contents(b)).toBe('B')
  expect(beforeRevert).not.toHaveBeenCalled()
  expect(listSnapshots(state)[0]?.status).toBe('committed')
})

it('reverts stacked snapshots in reverse order and never rolls over newer changes', async () => {
  const first = (await applyChanges([planFile(a, 'one')], opts)).id!
  const second = (await applyChanges([planFile(a, 'two')], opts)).id!
  expect(listSnapshots(state).map(s => s.id)).toEqual([second, first])
  await expect(revertSnapshot(first, opts)).rejects.toThrow(SnapshotConflict)
  await revertSnapshot(second, opts)
  expect(contents(a)).toBe('one')
  await revertSnapshot(first, opts)
  expect(readFileSync(a)).toStrictEqual(original)
})

it('detects corrupted backup and manifest before writing any target', async () => {
  const id = (await applyChanges([planFile(a, 'A'), planFile(b, 'B')], opts)).id!
  const dir = join(state, 'transactions', id)
  writeFileSync(join(dir, '0.before'), 'wrong bytes')
  await expect(revertSnapshot(id, opts)).rejects.toThrow(/integrity/)
  const m = join(dir, 'manifest.json')
  writeFileSync(m, contents(m).replace('committed', 'pending'))
  await expect(revertSnapshot(id, opts)).rejects.toThrow(/manifest/)
  expect(contents(a)).toBe('A')
  expect(contents(b)).toBe('B')
})

it('enforces root scope on both apply and revert, including artifact paths in private state', async () => {
  const outside = join(root, 'outside')
  await expect(applyChanges([{ path: outside, data: 'x' }], opts)).rejects.toThrow(/outside/)
  await expect(applyChanges([{ path: join(root, 'workspace 空格-neighbor', 'x'), data: 'x' }], opts)).rejects.toThrow(/outside/)
  await expect(revertSnapshot('../outside', opts)).rejects.toThrow(/identifier/)
  const recovery = join(state, 'recovery', 'session')
  const id = (await applyChanges([planFile(recovery, 'private'), planFile(a, 'A')], opts)).id!
  await expect(revertSnapshot(id, { ...opts, roots: [work] })).rejects.toThrow(/outside/)
  expect(contents(recovery)).toBe('private')
  await revertSnapshot(id, opts)
  expect(existsSync(recovery)).toBe(false)
})

it('rejects multiply-linked regular files and refuses to replace a racing create', async () => {
  expect(() => publish(a, 'do not overwrite', null)).toThrow(SnapshotConflict)
  expect(readFileSync(a)).toStrictEqual(original)
  const alias = join(root, 'outside')
  try {
    linkSync(a, alias)
  } catch (err) {
    if (process.platform !== 'win32' || (err as NodeJS.ErrnoException).code !== 'EPERM') throw err
    return // AppContainer mounts can prohibit creating any hard links.
  }
  await expect(applyChanges([planFile(a, 'new')], opts)).rejects.toThrow(/linked/)
  expect(readFileSync(alias)).toStrictEqual(original)
})

it('rejects nested directory links even when their destination exists, accepts explicitly trusted aliases', async () => {
  const link = join(work, 'link')
  const destination = join(root, 'other')
  mkdirSync(destination)
  try {
    symlinkSync(destination, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (err) {
    if (process.platform !== 'win32' || (err as NodeJS.ErrnoException).code !== 'EPERM') throw err
    // Restricted Windows tokens may not create junctions. The OS compatibility junction
    // is checked with lstat only, never opened or modified.
    const preexisting = join(process.env.ProgramData!, 'Application Data')
    expect(() => planFile(join(preexisting, 'fixture'), 'never')).toThrow(/link|junction/i)
    return
  }
  const through = join(link, 'target')
  expect(() => planFile(through, 'bad')).toThrow(/link|junction/i)
  await expect(applyChanges([{ path: through, data: 'bad' }], opts)).rejects.toThrow(/link|junction/i)
  for (const roots of [[work, link], [link, work]]) {
    expect(() => planFile(through, 'bad', 'test', undefined, roots)).toThrow(/link|junction/i)
    await expect(applyChanges([{ path: through, data: 'bad' }], { ...opts, roots })).rejects.toThrow(/link|junction/i)
  }
  expect(readdirSync(destination)).toEqual([])
  const roots = [link]
  const id = (await applyChanges([planFile(through, 'allowed', 'rule', undefined, roots)], { ...opts, roots })).id!
  expect(contents(join(destination, 'target'))).toBe('allowed')
  await revertSnapshot(id, { ...opts, roots })
  expect(readdirSync(destination)).toEqual([])
})

it('makes external metadata durable, validates dry runs and refuses undo without a handler', async () => {
  let ref: SnapshotContext | undefined
  const afterWrite = (ctx: SnapshotContext) => {
    ref = ctx
    expect(ctx.metadata).toEqual({ step: 'planned' })
    ctx.saveMetadata({ step: 'registered' })
    expect(listSnapshots(state)[0]).toMatchObject({ id: ctx.id, metadata: { step: 'registered' }, status: 'pending' })
  }
  const applied = await applyChanges([planFile(a, 'payload')], { ...opts,
    metadata: { step: 'planned' }, afterWrite, rollback: vi.fn() })
  expect(() => ref!.saveMetadata({})).toThrow(/read-only/)
  const beforeRevert = vi.fn()
  const validateRevert = vi.fn((ctx: SnapshotContext) => {
    expect(ctx.metadata).toEqual({ step: 'registered' })
    expect(() => ctx.saveMetadata({})).toThrow(/read-only/)
  })
  const id = applied.id!
  await expect(revertSnapshot(id, opts)).rejects.toThrow(/handler/)
  await revertSnapshot(id, { ...opts, dryRun: true, beforeRevert, validateRevert })
  expect(beforeRevert).not.toHaveBeenCalled()
  await revertSnapshot(id, { ...opts, beforeRevert, validateRevert })
  expect(validateRevert).toHaveBeenCalledTimes(2)
  expect(beforeRevert).toHaveBeenCalledOnce()
  expect(readFileSync(a)).toStrictEqual(original)
})

it('compensates registration failure and rolls back exactly', async () => {
  const rollback = vi.fn((ctx: SnapshotContext) => {
    expect(ctx.metadata).toEqual({ prepared: true })
    expect(contents(a)).toBe('ready')
  })
  await expect(applyChanges([planFile(a, 'ready'), planFile(b, 'created')], {
    ...opts, afterWrite(ctx) { ctx.saveMetadata({ prepared: true }); throw Error('index busy') }, rollback,
  })).rejects.toThrow(/index busy/)
  expect(rollback).toHaveBeenCalledOnce()
  expect(readFileSync(a)).toStrictEqual(original)
  expect(existsSync(b)).toBe(false)
  expect(listSnapshots(state)[0]?.status).toBe('rolled-back')
})

it('verifies target hashes after an external callback and protects concurrent edits during recovery', async () => {
  const rollback = vi.fn()
  await expect(applyChanges([planFile(a, 'ready'), planFile(b, 'created')], {
    ...opts, afterWrite() { writeFileSync(a, 'concurrent edit') }, rollback,
  })).rejects.toThrow(/Partial rollback/)
  expect(contents(a)).toBe('concurrent edit')
  expect(existsSync(b)).toBe(false)
  expect(rollback).toHaveBeenCalledOnce()
  const [pending] = listSnapshots(state)
  expect(pending?.status).toBe('pending')
  await expect(applyChanges([planFile(b, 'new')], opts)).rejects.toThrow(/interrupted/)
  writeFileSync(a, 'ready')
  await revertSnapshot(pending!.id, opts)
  expect(readFileSync(a)).toStrictEqual(original)
})

it('serializes competing processes during external validation and retries interrupted external undo', async () => {
  const id = (await applyChanges([planFile(a, 'ready')], {
    ...opts, async afterWrite() {
      await expect(applyChanges([planFile(b, 'created')], opts)).rejects.toThrow(/active/)
    }, rollback() {},
  })).id!
  await expect(revertSnapshot(id, { ...opts, beforeRevert() { throw Error('index busy') } })).rejects.toThrow(/busy/)
  expect(contents(a)).toBe('ready')
  expect(listSnapshots(state)[0]?.status).toBe('reverting')
  await revertSnapshot(id, { ...opts, beforeRevert() {} })
  expect(readFileSync(a)).toStrictEqual(original)
})

it('recovers the journal and stale process lock after a real child process exits mid-transaction', async () => {
  const program = [
    "import {registerHooks} from 'node:module'",
    "registerHooks({resolve(s,c,next){return next(s.startsWith('./snapshot-') ? s.replace('.js','.ts'):s,c)}})",
    'const {applyChanges}=await import(process.argv[1])',
    'const [path,work,stateDir]=process.argv.slice(2)',
    "await applyChanges([{path,data:'child'}],{stateDir,roots:[work],afterWrite(ctx){ctx.saveMetadata({phase:1});process.exit(23)},rollback(){}})",
  ].join('\n')
  const proc = spawnSync(process.execPath, ['--input-type=module', '-e', program,
    pathToFileURL(resolve('packages/core/src/snapshot.ts')).href, a, work, state], { encoding: 'utf8', windowsHide: true })
  expect(proc.status, proc.stderr).toBe(23)
  expect(contents(a)).toBe('child')
  const [entry] = listSnapshots(state)
  expect(entry).toMatchObject({ status: 'pending', metadata: { phase: 1 } })
  const beforeRevert = vi.fn()
  await revertSnapshot(entry!.id, { ...opts, beforeRevert })
  expect(beforeRevert).toHaveBeenCalledOnce()
  expect(readFileSync(a)).toStrictEqual(original)
})

it('rejects stale authorization to permission changes or alternate Windows streams', async () => {
  if (process.platform === 'win32') {
    expect(() => planFile(a + ':hidden', 'new')).toThrow(/Windows/)
    expect(() => planFile(join(work, 'NUL.txt'), 'new')).toThrow(/Windows/)
    return
  }
  const id = (await applyChanges([planFile(a, 'ready')], opts)).id!
  chmodSync(a, 0o600)
  await expect(revertSnapshot(id, opts)).rejects.toThrow(SnapshotConflict)
})
