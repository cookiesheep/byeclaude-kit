import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
    const query = this.owner.prepare(this.sql)
    if (query.columns().length) {
      const rows = query.all(...this.values).map(row => ({ ...row }) as T)
      const changes = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(this.sql)
        ? Number(this.owner.prepare('SELECT changes() AS n').get()?.n) : 0
      return { results: rows, meta: { changes } }
    }
    return { results: [], meta: { changes: Number(query.run(...this.values).changes) } }
  }
}

export class LocalDatabase implements Database {
  private readonly db: DatabaseSync

  constructor(file = ':memory:', sqlDirectory = resolve('apps/api')) {
    this.db = new DatabaseSync(file, { allowExtension: false, timeout: 3000 })
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF')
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
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  close() { this.db.close() }
}
