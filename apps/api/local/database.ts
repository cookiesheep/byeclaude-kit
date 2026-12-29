import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openSQLite, rollbackSQLite } from '../../../packages/core/src/sqlite.js'
import type { Database, QueryResult, SQLValue, Statement } from '../src/types.js'

/** Small local adapter for tests and development. It never opens a Cloudflare connection. */
class LocalStatement implements Statement {
  constructor(readonly owner: DatabaseSync, readonly sql: string, readonly values: SQLValue[] = []) {}
  bind(...values: SQLValue[]) { return new LocalStatement(this.owner, this.sql, values) }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.owner.prepare(this.sql).get(...this.values)
    return row === undefined ? null : { ...row } as T
  }

  async all<T = Record<string, unknown>>() { return this.execute<T>() }
  async run() { return this.execute() }

  execute<T>(): QueryResult<T> {
    // all() runs writes once and returns [] without RETURNING, including on Node 22.13.
    // changes() alone retains a previous write after a SELECT. Compare the connection's
    // total before and after this synchronous statement, including writes inside a CTE.
    const counts = this.owner.prepare('SELECT total_changes() AS total, changes() AS direct')
    const before = counts.get()!.total
    const rows = this.owner.prepare(this.sql).all(...this.values).map(row => ({ ...row }) as T)
    const after = counts.get()!
    const changes = after.total === before ? 0 : Number(after.direct)
    return { results: rows, meta: { changes } }
  }
}

export class LocalDatabase implements Database {
  private readonly db: DatabaseSync

  constructor(file = ':memory:', sqlDirectory = resolve('apps/api')) {
    this.db = openSQLite(file, 3000)
    try {
      for (const name of ['schema.sql', 'repositories.sql']) {
        this.db.exec(readFileSync(resolve(sqlDirectory, name), 'utf8'))
      }
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  prepare(sql: string): Statement { return new LocalStatement(this.db, sql) }

  async batch<T = Record<string, unknown>>(statements: Statement[]): Promise<QueryResult<T>[]> {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = statements.map(s => {
        if (!(s instanceof LocalStatement) || s.owner !== this.db) throw Error('Statement belongs to another database.')
        return s.execute<T>()
      })
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      rollbackSQLite(this.db)
      throw error
    }
  }

  close() { this.db.close() }
}
