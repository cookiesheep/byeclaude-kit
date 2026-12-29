import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readRegular, SnapshotConflict } from '../packages/core/src/snapshot-io.js'

const probe = vi.hoisted(() => ({ path: '', simulate: false, differentVolume: false }))
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  const base = 2n ** 54n
  function virtual(stat: import('node:fs').Stats | import('node:fs').BigIntStats, descriptor: boolean) {
    const ino = base + (descriptor && !probe.differentVolume ? 1n : 0n)
    const dev = descriptor && probe.differentVolume ? 2n : 1n
    stat.ino = typeof stat.ino === 'bigint' ? ino : Number(ino)
    stat.dev = typeof stat.dev === 'bigint' ? dev : Number(dev)
  }
  return {
    ...fs,
    lstatSync(path: string, options?: import('node:fs').StatOptions) {
      const value = fs.lstatSync(path, options)
      if (value && probe.simulate && path === probe.path) virtual(value, false)
      return value
    },
    fstatSync(fd: number, options?: import('node:fs').StatOptions) {
      const value = fs.fstatSync(fd, options)
      if (probe.simulate) virtual(value, true)
      return value
    },
  }
})

let root: string
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kit-fsid-')))
  probe.path = join(root, 'sample')
  writeFileSync(probe.path, 'stable')
})
afterEach(() => {
  probe.simulate = false
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

it('reads a stable regular file even if Windows path stats omit the volume number', () => {
  expect(readRegular(probe.path)?.data.toString()).toBe('stable')
})

it.each([false, true])('rejects swapped file identities, including distinct 64-bit inode values (different volume %s)', different => {
  probe.differentVolume = different
  probe.simulate = true
  expect(() => readRegular(probe.path)).toThrow(SnapshotConflict)
})
