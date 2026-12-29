/**
 * Narrow structural subset of Cloudflare D1 shared by the Worker and local SQLite.
 * SQL is always static. Dynamic values go through bind().
 */
export type SQLValue = string | number | null
export interface QueryResult<T> {
  results: T[]
  meta: { changes: number }
}
export interface Statement {
  bind(...values: SQLValue[]): Statement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<{ meta: { changes: number } }>
}
export interface Database {
  prepare(sql: string): Statement
  batch<T = Record<string, unknown>>(statements: Statement[]): Promise<QueryResult<T>[]>
}
export interface Env {
  DB: Database
  RATE_SECRET?: string
  SITE_KEYS?: string
  GITHUB_TOKEN?: string
}
