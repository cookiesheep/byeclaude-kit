import { createHmac, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOTS_CHECKED, BOTS_PREFIXES, BOTS_URL, mergeReservation, mergeRobots, planEdge,
  type EdgeOptions } from '../packages/shield/src/edge.js'
import { applyChanges, revertSnapshot } from '../packages/core/src/snapshot.js'

let root: string
let site: string
let template: string
const checked = Date.parse(BOTS_CHECKED)
const hour = 3600000
const addr = '34.162.230.222'
const request = (ua = 'ClaudeBot', ip: string | null = addr, path = '/docs', cf = true, extra = {}) => {
  const req = new Request('https://site.invalid' + path, { headers: {
    'user-agent': ua, ...(ip ? { 'cf-connecting-ip': ip } : {}), ...extra,
  } })
  return cf ? Object.assign(req, { cf: { colo: 'test' } }) : req
}
type Context = { waitUntil?(task: Promise<void>): void }
type Run = (req: Request, env?: Record<string, string>, ctx?: Context) => Promise<Response>
const req = createRequire(import.meta.url)
const pending: Promise<void>[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'edge-fixture-'))
  site = join(root, 'site')
  template = join(site, 'byeclaude-edge')
  mkdirSync(site)
  vi.spyOn(Date, 'now').mockReturnValue(checked + 1000)
})

afterEach(async () => {
  await Promise.all(pending.splice(0))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

function generate(options?: EdgeOptions): Run {
  const plan = planEdge(site, options)
  for (const file of plan.changes) {
    mkdirSync(dirname(file.path), { recursive: true })
    writeFileSync(file.path, file.data)
  }
  const worker = req(join(template, 'worker.mjs')).default
  return (request, env, ctx) => worker.fetch(request, {
    ASSETS: { fetch: async () => new Response('allowed') }, ...env,
  }, ctx)
}

it('creates a reversible site policy without touching unrelated groups or private source data', async () => {
  const original = '\uFEFF# local\r\nUser-agent: *\r\nDisallow: /private\r\nSitemap: https://example.org/sitemap.xml\r\n'
  writeFileSync(join(site, 'robots.txt'), original)
  mkdirSync(join(site, '.well-known'))
  const rule = '[\r\n  { "location":"/a/", "tdm-reservation":1, "tdm-policy":"https://example.org/policy" }\r\n]\r\n'
  writeFileSync(join(site, '.well-known/tdmrep.json'), rule)
  const plan = planEdge(site)
  expect(plan.changes).toHaveLength(11)
  expect(plan.changes.map(f => relative(site, f.path))).not.toContain('LICENSE')
  expect(plan.warnings.join(' ')).toContain('github.com')
  const opt = { roots: [site], stateDir: join(root, 'state') }
  const result = await applyChanges(plan.changes, opt)
  const robots = readFileSync(join(site, 'robots.txt'), 'utf8')
  expect(robots.startsWith(original)).toBe(true)
  expect(robots).toContain('User-agent: ClaudeBot\r\nDisallow: /')
  expect(robots).not.toContain('Claude-User')
  const entries = JSON.parse(readFileSync(join(site, '.well-known/tdmrep.json'), 'utf8'))
  expect(entries).toEqual([...JSON.parse(rule), { location: '/', 'tdm-reservation': 1 }])
  expect(planEdge(site).changes).toEqual([])
  await revertSnapshot(result.id!, opt)
  expect(readFileSync(join(site, 'robots.txt'), 'utf8')).toBe(original)
  expect(readFileSync(join(site, '.well-known/tdmrep.json'), 'utf8')).toBe(rule)
  expect(existsSync(template)).toBe(false)
})

it('handles pre-existing disallow rules and keeps explicit user exceptions protected', () => {
  const full = 'User-agent: claudebot\nDisallow: /\n'
  expect(mergeRobots(full)).toBe(full)
  const opts = { blockSearch: true, blockUser: true }
  const extra = mergeRobots(full, opts)
  expect(extra).toContain('Claude-SearchBot')
  expect(extra).toContain('Claude-User')
  expect(mergeRobots(extra, opts)).toBe(extra)
  expect(mergeRobots(extra)).not.toContain('Claude-User')
  expect(mergeRobots(extra)).toContain(full)
  for (const bad of [
    full + 'Allow: /somewhere\n', 'user-agent: ClaudeBot\nDisallow: \n',
    'User-agent: *\n', '# BEGIN byeclaude-kit\n', extra.replace('Claude-User', 'Changed'),
    '#'.repeat(512000),
  ]) expect(() => mergeRobots(bad)).toThrow()
  expect(mergeRobots('')).toContain('ClaudeBot')
  expect(mergeRobots('')).not.toMatch(/Claude-Web|anthropic-ai/)
})

it('preserves existing TDM policies and rejects explicit opt-ins, malformed files and changed templates', () => {
  const doc = '[{"location":"/","tdm-reservation":1}]'
  expect(mergeReservation(doc)).toBe(doc)
  expect(JSON.parse(mergeReservation('[]'))).toEqual(JSON.parse(doc))
  expect(JSON.parse(mergeReservation(''))).toEqual(JSON.parse(doc))
  for (const item of ['{', '{}', '[null]', '[{"tdm-reservation":0,"location":"/"}]', '[{"location":"/"}]']) {
    expect(() => mergeReservation(item)).toThrow()
  }
  generate()
  expect(planEdge(site, { blockSearch: true }).changes.length).toBeGreaterThan(1)
  writeFileSync(join(template, 'worker.mjs'), 'manual edit\n')
  expect(() => planEdge(site)).toThrow(/edited edge template/)
})

it('rejects ambiguous source headers, crawler substrings and non-training products by default', async () => {
  const run = generate()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  for (const item of [
    request('Claude-SearchBot'), request('Claude-User'), request('Claude-Web'), request('anthropic-ai'),
    request('FakeClaudeBot'), request('not-ClaudeBot'), request('ClaudeBot-Extra'), request('ClaudeBot Claude-User'),
    request('ClaudeBot', null, '/', true, { 'x-forwarded-for': addr, 'x-real-ip': addr }),
    request('ClaudeBot', addr, '/', false), request('ClaudeBot', addr, '/', true, { 'cf-worker': 'example.org' }),
    request('ClaudeBot', addr, '/robots.txt?a=1'), request('ClaudeBot', addr, '/.well-known/tdmrep.json'),
    ...['34.162.230.223', '34.162.230.0222', '34.162.230.222, 1.1.1.1', '34.162.230.222:123', '999.999.999.999',
      '216.73.215.255', '216.73.220.0', '153.61.208.191', '153.61.208.224', '::', '::garbage'].map(ip => request('ClaudeBot', ip)),
  ]) {
    const result = await run(item)
    expect(result.status).toBe(200)
    expect(result.headers.get('TDM-Reservation')).toBe('1')
    expect(await result.text()).toBe('allowed')
  }
  expect(fetch).not.toHaveBeenCalled()
})

it('enforces the exact 403 for all pinned prefixes and their network boundaries', async () => {
  const run = generate()
  expect(BOTS_PREFIXES.length).toBe(15)
  const ips = BOTS_PREFIXES.map(prefix => prefix.split('/')[0]!)
  for (const ip of [...ips, '216.73.219.255', '153.61.208.223', '::ffff:' + addr, '::ffff:22a2:e6de']) {
    const response = await run(request('Mozilla/5.0 (compatible; cLaUdEbOt/1.0; +https://example.org)', ip))
    expect(response.status, ip).toBe(403)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(await response.text()).toBe('Excluded under MITNC-1.1')
  }
})

it('reports only training denials, signs exact bytes and never sends client data', async () => {
  const run = generate({ blockSearch: true, blockUser: true })
  const env = { BYECLAUDE_SITE_ID: 'fixture_site_1', BYECLAUDE_SITE_SECRET: randomBytes(32).toString('hex'),
    BYECLAUDE_REPORT_URL: 'https://observatory.invalid/v1/blocks' }
  const network = vi.fn(async (_url: string, _init: RequestInit) => new Response('ack'))
  vi.stubGlobal('fetch', network)
  const context = { waitUntil: (task: Promise<void>) => { pending.push(task) } }
  expect((await run(request(), {}, context)).status).toBe(403)
  for (const ua of ['Claude-User', 'Claude-SearchBot']) expect((await run(request(ua), env, context)).status).toBe(403)
  await run(request('ClaudeBot', '198.51.100.1'), env, context)
  await run(request(), { ...env, BYECLAUDE_REPORT_URL: 'http://observatory.invalid/v1/blocks' }, context)
  await run(request(), { ...env, BYECLAUDE_REPORT_URL: 'https://observatory.invalid/v1/blocks?payload=x' }, context)
  for (let i = 0; i < 2; i++) expect((await run(request('ClaudeBot', addr, '/private?q=private'), env, context)).status).toBe(403)
  await Promise.all(pending)
  expect(network).toHaveBeenCalledTimes(2)
  const ids = new Set<string>()
  for (const [endpoint, init] of network.mock.calls) {
    expect(endpoint).toBe(env.BYECLAUDE_REPORT_URL)
    expect(init.redirect).toBe('error')
    const raw = String(init.body)
    const body = JSON.parse(raw)
    expect(body).toStrictEqual({ siteId: env.BYECLAUDE_SITE_ID, nonce: expect.any(String), timestamp: Date.now(), count: 1 })
    ids.add(body.nonce)
    expect(new Headers(init.headers).get('x-byeclaude-signature'))
      .toBe(createHmac('sha256', env.BYECLAUDE_SITE_SECRET).update(raw).digest('hex'))
    expect(raw).not.toMatch(/private|ClaudeBot|34\.162|invalid/)
  }
  expect(ids.size).toBe(2)
  network.mockRejectedValueOnce(Error('offline'))
  expect((await run(request(), env, context)).status).toBe(403)
})

it('refreshes from the official URL, deduplicates concurrent lookups, limits staleness and handles IPv6', async () => {
  const run = generate()
  const t = checked + hour
  vi.spyOn(Date, 'now').mockReturnValue(t)
  const feed = { creationTime: new Date(t).toISOString(), prefixes: [
    { ipv4Prefix: '34.162.230.223/32' }, { ipv6Prefix: '2001:db8::/64' },
  ] }
  const network = vi.fn(async () => Response.json(feed))
  vi.stubGlobal('fetch', network)
  const batch = await Promise.all([addr, '34.162.230.223', '2001:db8:0:0::1', '2001:db8:0:1::1']
    .map(ip => run(request('ClaudeBot', ip))))
  expect(batch.map(item => item.status)).toEqual([200, 403, 403, 200])
  expect(network).toHaveBeenCalledExactlyOnceWith(BOTS_URL, expect.objectContaining({ credentials: 'omit', redirect: 'error' }))
  vi.spyOn(Date, 'now').mockReturnValue(t + hour)
  network.mockResolvedValueOnce(Response.json({ ...feed, prefixes: [{ ipv4Prefix: '0.0.0.0/0' }] }))
  expect((await run(request('ClaudeBot', '34.162.230.223'))).status).toBe(403)
  expect((await run(request())).status).toBe(200)
  expect(network).toHaveBeenCalledTimes(2)
  vi.spyOn(Date, 'now').mockReturnValue(t + 25 * hour)
  network.mockRejectedValueOnce(Error('offline'))
  expect((await run(request('ClaudeBot', '34.162.230.223'))).status).toBe(200)
})

it('never blocks on unvalidated feeds after expiry', async () => {
  const run = generate()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const valid = { creationTime: new Date(checked).toISOString(), prefixes: [{ ipv4Prefix: addr + '/32' }] }
  let now = checked + 25 * hour
  const malformed = [
    new Response('no JSON'), new Response('no', { status: 500 }), new Response(' '.repeat(140000)),
    Response.json({ ...valid, creationTime: '1990-01-01T00:00:00Z' }),
    Response.json({ ...valid, creationTime: '2999-01-01T00:00:00Z' }),
    ...[[], [null], [{ ipv6Prefix: '::/1' }], [{ ipv4Prefix: '10.0.0.1/32' }],
      [{ ipv4Prefix: '34.162.230.222/24' }], [...valid.prefixes, ...valid.prefixes],
    ].map(prefixes => Response.json({ ...valid, prefixes })),
  ]
  for (const response of malformed) {
    vi.spyOn(Date, 'now').mockReturnValue(now += hour)
    fetch.mockResolvedValueOnce(response)
    expect((await run(request())).status).toBe(200)
  }
  vi.spyOn(Date, 'now').mockReturnValue(now + hour)
  fetch.mockResolvedValueOnce(Response.json(valid))
  expect((await run(request())).status).toBe(403)
})

it.each(['middleware', 'proxy'])('executes the generated %s through a test Vercel ingress', async kind => {
  generate()
  const path = join(template, kind + '.ts')
  const source = readFileSync(path, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 }, reportDiagnostics: true,
  })
  expect(compiled.diagnostics).toEqual([])
  const js = compiled.outputText.replace("'next/server'", "'./next-stub.mjs'")
  writeFileSync(join(template, 'next-stub.mjs'), "export const NextResponse = {next:()=>new Response('next')}")
  writeFileSync(join(template, kind + '.mjs'), js)
  const handle = req(join(template, kind + '.mjs'))[kind]
  const input = (name: string) => request('ClaudeBot', null, '/', false, { [name]: addr })
  try {
    vi.stubEnv('VERCEL', '')
    expect((await handle(input('x-vercel-forwarded-for'))).status).toBe(200)
    vi.stubEnv('VERCEL', '1')
    expect((await handle(input('x-forwarded-for'))).status).toBe(200)
    expect((await handle(input('x-vercel-forwarded-for'))).status).toBe(403)
  } finally { vi.unstubAllEnvs() }
})

it('renders Nginx ranges, expiry maps and a standalone refresh command', () => {
  generate({ blockSearch: true })
  const conf = readFileSync(join(template, 'nginx-http.conf'), 'utf8')
  for (const prefix of BOTS_PREFIXES) expect(conf).toContain(prefix + ' 1;')
  expect(conf).toContain('1:1:0:010')
  expect(conf).not.toContain('1:1:0:001')
  const enabled = [...conf.matchAll(/~(\^\d+.*?\[\.\]) 1;/g)].map(match => new RegExp(match[1]!))
  const active = (ms: number) => enabled.some(re => re.test(ms / 1000 + '.000'))
  expect(active(checked - 1000)).toBe(false)
  expect(active(checked)).toBe(true)
  expect(active(checked + 24 * hour - 1000)).toBe(true)
  expect(active(checked + 24 * hour)).toBe(false)
  const url = pathToFileURL(join(template, 'refresh-nginx.mjs')).href
  const program = [
    'Date.now = () => ' + checked,
    'globalThis.fetch = async () => Response.json(' + JSON.stringify({
      creationTime: BOTS_CHECKED, prefixes: [{ ipv4Prefix: addr + '/32' }],
    }) + ')',
    'await import(' + JSON.stringify(url) + ')',
  ].join('\n')
  const refreshed = execFileSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8', windowsHide: true })
  expect(refreshed).toContain(addr + '/32 1;')
  expect(refreshed).not.toContain('216.73.216.0/22')
  expect(refreshed).toContain('1:1:0:010')
})
