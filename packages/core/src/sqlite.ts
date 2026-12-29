import type { DatabaseSync } from 'node:sqlite'

/** The JS timeout option is silently ignored before Node 22.16. */
export function openSQLite(path: string, busyMs: number, readOnly = false) {
  if (!Number.isInteger(busyMs) || busyMs < 0 || busyMs > 0x7fffffff) throw RangeError('Invalid SQLite busy timeout')
  // Keep commands that need no database independent of Node's experimental SQLite flag.
  const sqlite = process.getBuiltinModule('node:sqlite')
  if (!sqlite) throw Error('This operation requires Node with built-in SQLite enabled.')
  const db = new sqlite.DatabaseSync(path, { readOnly, allowExtension: false })
  try {
    db.exec('PRAGMA busy_timeout=' + busyMs + '; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** SQLite can already have rolled back on a constraint, I/O or space error. */
export function rollbackSQLite(db: DatabaseSync) {
  if (db.isTransaction === false) return
  try { db.exec('ROLLBACK') }
  catch (error) {
    // Node 22.13–22.15 has no isTransaction. Keep the original failure in this one case.
    if ((error as Error).message !== 'cannot rollback - no transaction is active') throw error
  }
}
