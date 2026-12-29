import { badge } from './badge.js'
import { collect, enqueue, inventory, isRepositoryName, repository } from './github.js'
import { HttpError, json, requireMethod } from './http.js'
import { expire, receiveBlock, receiveMigration, throttle, totals } from './report.js'
import type { Env } from './types.js'

const publicCache = { 'Cache-Control': 'public, max-age=10, must-revalidate' }
const absent = () => new HttpError(404, 'No public verification found')

async function queue(request: Request, env: Env, repo: string) {
  await throttle(request, env, 'enqueue')
  await enqueue(env, repo)
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (url.search || url.hash) throw new HttpError(400, 'Unexpected query')
  const path = url.pathname
  if (path === '/v1/summary') {
    requireMethod(request, 'GET', 'HEAD')
    const [github, counts] = await Promise.all([inventory(env), totals(env.DB)])
    return json({ asOf: new Date().toISOString(), github, ...counts }, 200, publicCache)
  }
  if (path === '/v1/reports' || path === '/v1/blocks') {
    requireMethod(request, 'POST')
    return path === '/v1/reports' ? receiveMigration(request, env) : receiveBlock(request, env)
  }
  if (path.startsWith('/v1/repo/')) {
    requireMethod(request, 'GET', 'HEAD', 'POST')
    const repo = path.slice('/v1/repo/'.length)
    if (!isRepositoryName(repo)) throw absent()
    if (request.method === 'POST') {
      if (request.body) {
        const reader = request.body.getReader()
        try {
          if (!(await reader.read()).done) {
            void reader.cancel().catch(() => {})
            throw new HttpError(400, 'Submit only the public repository name')
          }
        } finally { reader.releaseLock() }
      }
      await queue(request, env, repo)
      return json({ queued: true }, 202)
    }
    const found = await repository(env, repo)
    if (!found) throw absent()
    return json({ repository: found }, 200, publicCache)
  }
  if (path.startsWith('/v1/badge/') && path.endsWith('.svg')) {
    requireMethod(request, 'GET', 'HEAD')
    const repo = path.slice('/v1/badge/'.length, -4)
    if (!isRepositoryName(repo)) throw absent()
    const found = await repository(env, repo)
    if (found) return badge('verified')
    if (request.method === 'GET') {
      // A badge fetch can only request a bounded future check. It can never
      // add evidence or synchronously fetch the submitted name from GitHub.
      try {
        await queue(request, env, repo)
        return badge('pending')
      } catch { /* No secret or quota. Keep the badge neutral. */ }
    }
    return badge('unknown')
  }
  throw new HttpError(404, 'Unknown endpoint')
}

async function handle(request: Request, env: Env) {
  try {
    return await route(request, env)
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status, error.headers)
    // Do not forward database errors, request fragments, headers or configuration.
    return json({ error: 'Service unavailable' }, 503)
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const result = await handle(request, env)
    return request.method === 'HEAD' ? new Response(null, result) : result
  },
  async scheduled(_event: unknown, env: Env) {
    await expire(env.DB)
    await collect(env)
  },
}
