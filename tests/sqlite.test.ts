import { afterEach, beforeEach, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalDatabase } from '../apps/api/local/database.js'
import { openSQLite } from '../packages/core/src/sqlite.js'

let db: LocalDatabase
beforeEach(() => { db = new LocalDatabase() })
afterEach(() => db.close())

it('loads the CLI without SQLite and explains the requirement only when a database is opened', () => {
  if (!process.allowedNodeEnvironmentFlags.has('--no-experimental-sqlite')) return
  const script = [
    "import assert from 'node:assert/strict'",
    "import { registerSources } from './scripts/source-loader.mjs'",
    'registerSources()',
    "await import('./packages/cli/src/run.ts')",
    "const { openSQLite } = await import('./packages/core/src/sqlite.ts')",
    "assert.throws(() => openSQLite(':memory:', 120), /built-in SQLite enabled/)",
  ].join('\n')
  const child = spawnSync(process.execPath, ['--no-experimental-sqlite', '--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 15000, windowsHide: true })
  expect(child.status, child.stderr).toBe(0)
})

it('keeps SQLite lock waits, foreign keys and schema protections on the minimum Node runtime', async () => {
  expect(await db.prepare('PRAGMA busy_timeout').first()).toEqual({ timeout: 3000 })
  expect(await db.prepare('PRAGMA foreign_keys').first()).toEqual({ foreign_keys: 1 })
  expect(await db.prepare('PRAGMA trusted_schema').first()).toEqual({ trusted_schema: 0 })
})

it('retains read-only access, forbids extensions and applies the Codex wait on an actual database', () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-sqlite-'))
  const file = join(root, 'test.db')
  try {
    expect(() => openSQLite(file, 120, true)).toThrow()
    const writer = openSQLite(file, 120)
    try { writer.exec('CREATE TABLE sample(n INTEGER)') } finally { writer.close() }
    const preview = openSQLite(file, 120, true)
    try {
      expect(preview.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(120)
      expect(() => preview.enableLoadExtension(true)).toThrow()
      expect(() => preview.exec('INSERT INTO sample VALUES (1)')).toThrow(/readonly/i)
      expect(preview.prepare('SELECT * FROM sample').all()).toEqual([])
    } finally { preview.close() }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
})

it('executes each statement once, counts writes and returns row data without counting reads', async () => {
  const result = await db.batch([
    db.prepare('UPDATE report_totals SET sessions=sessions+1'),
    db.prepare('UPDATE report_totals SET sessions=sessions+2 RETURNING sessions'),
    db.prepare('SELECT sessions FROM report_totals'),
    db.prepare('UPDATE report_totals SET sessions=99 WHERE id=0 RETURNING sessions'),
    db.prepare('WITH amount(n) AS (VALUES (4)) UPDATE report_totals SET sessions=(SELECT n FROM amount)'),
  ])
  expect(result).toEqual([
    { results: [], meta: { changes: 1 } },
    { results: [{ sessions: 3 }], meta: { changes: 1 } },
    { results: [{ sessions: 3 }], meta: { changes: 0 } },
    { results: [], meta: { changes: 0 } },
    { results: [], meta: { changes: 1 } },
  ])
})

it.each(['ABORT', 'ROLLBACK'])('recovers the connection after a partial batch with OR %s', async action => {
  await expect(db.batch([
    db.prepare('UPDATE report_totals SET sessions=7'),
    db.prepare('INSERT OR ' + action + ' INTO report_totals (id) VALUES (1)'),
  ])).rejects.toThrow(/UNIQUE/)
  const [next] = await db.batch([db.prepare('SELECT sessions FROM report_totals')])
  expect(next?.results).toEqual([{ sessions: 0 }])
})
