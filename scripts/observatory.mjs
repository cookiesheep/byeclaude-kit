import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import worker from '../apps/api/dist/apps/api/src/index.js'
import { enqueue, inventory, isRepositoryName } from '../apps/api/dist/apps/api/src/github.js'
import { LocalDatabase } from '../apps/api/dist/apps/api/local/database.js'
import { onRequest } from '../apps/api/dist/apps/observatory/functions/v1/[[route]].js'

const root = 'apps/observatory/dist'
const publicFile = /^\/(?:index\.html|mark\.svg|theme\.css|ui\/[a-z-]+\.js)$/
const html = /^\/(?:repo\/[\w.-]+\/[\w.-]+\/?|receipt\/?|method\/?)?$/
const types = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml' }
const headers = () => Object.fromEntries(readFileSync(join(root,'_headers'),'utf8').split(/\r?\n\r?\n/)[0]
  .split(/\r?\n/).slice(1).map(row => {
    const at = row.indexOf(':')
    return [row.slice(0, at).trim(), row.slice(at + 1).trim()]
  }))

export async function listen(env, port = 0) {
  const security = headers()
  const host = '127.0.0.1'
  let origin = ''
  const server = createServer(async (req, res) => {
    const send = (status, body, extra = {}) => {
      res.writeHead(status, { ...security, ...extra })
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    try {
      if (req.headers.host !== origin.slice(7) || !req.url.startsWith('/') || req.url.startsWith('//') ||
          (req.headers.origin && req.headers.origin !== origin)) return send(403)
      const url = new URL(req.url, origin)
      if (url.origin !== origin) return send(403)
      if (url.pathname.startsWith('/v1/')) {
        let size = 0
        const parts = []
        for await (const part of req) {
          size += part.byteLength
          if (size > 4096) return send(413)
          parts.push(part)
        }
        const incoming = new Headers()
        for (const key of ['accept','content-encoding','content-type','x-byeclaude-signature','origin','sec-fetch-site']) {
          if (typeof req.headers[key] === 'string') incoming.set(key, req.headers[key])
        }
        incoming.set('cf-connecting-ip', host)
        const request = new Request(url, { method: req.method, headers: incoming,
          body: size && req.method === 'POST' ? Buffer.concat(parts) : undefined })
        const result = await onRequest({ request, env: { OBSERVATORY_API: {
          fetch: r => worker.fetch(r, env),
        } } })
        return send(result.status, new Uint8Array(await result.arrayBuffer()), Object.fromEntries(result.headers))
      }
      if (!['HEAD','GET'].includes(req.method)) return send(405)
      const key = html.test(url.pathname) ? '/index.html' : url.pathname
      if (!publicFile.test(key)) return send(404)
      const path = join(root, key)
      if (!existsSync(path) || !statSync(path).isFile() || lstatSync(path).isSymbolicLink()) return send(404)
      return send(200, readFileSync(path), {
        'content-type': types[key.split('.').at(-1)] + '; charset=utf-8', 'cache-control': 'no-store',
      })
    } catch { return send(500, 'Local service unavailable') }
  })
  server.requestTimeout = 10000
  await new Promise((ok, fail) => server.once('error', fail).listen(port, host, ok))
  origin = 'http://' + host + ':' + server.address().port
  return { origin, close: () => new Promise(ok => { server.close(ok); server.closeAllConnections() }) }
}

async function run() {
  const { values } = parseArgs({ options: {
    port: { type: 'string', default: '43103' }, persist: { type: 'boolean' },
    collect: { type: 'boolean' }, repo: { type: 'string', multiple: true },
    once: { type: 'boolean' }, lifetime: { type: 'string' },
  } })
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Choose a valid local port.')
  if (values.repo?.some(repo => !isRepositoryName(repo))) throw Error('Use one --repo owner/name per public repository.')
  if (values.lifetime !== undefined && !/^[1-9]\d{0,4}$/.test(values.lifetime)) throw Error('Invalid lifetime in seconds.')
  if (values.persist) mkdirSync('output', { recursive: true, mode: 0o700 })
  const db = new LocalDatabase(values.persist ? 'output/observatory.sqlite' : ':memory:')
  const env = {
    DB: db, RATE_SECRET: process.env.RATE_SECRET || randomBytes(32).toString('hex'),
    SITE_KEYS: process.env.SITE_KEYS,
    ...(values.collect ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN } : {}),
  }
  if (values.persist && !process.env.RATE_SECRET) console.warn('Use a stable private RATE_SECRET to resume pending jobs between restarts.')
  const sweep = async () => {
    await worker.scheduled({}, env)
    const gh = await inventory(env)
    console.log('Collector · ' + gh.repositories + ' verified repositories · ' + gh.stars + ' stars')
  }
  for (const repo of values.repo ?? []) await enqueue(env, repo)
  if (values.collect || values.repo?.length) await sweep()
  if (values.once) { db.close(); return }
  const { origin, close } = await listen(env, port)
  console.log('ByeClaude Observatory    ' + origin + (values.collect ? '    5-minute collection enabled' : '    offline database'))
  const timer = values.collect ? setInterval(() => {
    sweep().catch(() => console.error('Collection postponed. Check API limits and settings.'))
  }, 300000) : undefined
  const done = async () => {
    clearInterval(timer)
    clearTimeout(limit)
    await close()
    db.close()
  }
  const limit = values.lifetime ? setTimeout(done, Number(values.lifetime) * 1000) : undefined
  process.once('SIGINT', done)
  process.once('SIGTERM', done)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(() => { console.error('Local observatory failed. Check options, build artifacts and API availability.'); process.exitCode = 1 })
}
