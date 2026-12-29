import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalDatabase } from '../apps/api/local/database.js'
import type { Env } from '../apps/api/src/types.js'
import { collect, enqueue, inventory, isRepositoryName, repository } from '../apps/api/src/github.js'
import { day, freshness, isLicensePath, matchesBody } from '../apps/api/src/github-remote.js'
import { TEMPLATE, licenseText } from '../packages/shield/src/license.js'

const start = Date.parse('2026-11-12T12:00:00Z')
const sha = 'abcde12345'.repeat(4)
const canonical = 'Unit/App'
const standard = licenseText('Copyright (c) 2026 Example Team')
const notice = 'LICENSES/LicenseRef-MITNC-1.1.txt'
let db: LocalDatabase
let env: Env
let clock = start

interface Hit { url: URL, init: RequestInit }
let hits: Hit[]
type Server = (url: URL, index: number) => Response | Promise<Response>
const text = (body: string) => new Response(body)
const error = (status: number) => new Response(null, { status })
const json = (data: unknown) => Response.json(data)
const empty = { total_count: 0, incomplete_results: false, items: [] }
const item = (full_name = canonical, extra = {}) => ({
  id: 500, full_name, visibility: 'public', private: false, fork: false, is_template: false,
  default_branch: 'trunk', stargazers_count: 21, language: 'TypeScript', ...extra,
})
const ref = (rev = sha) => json({ ref: 'refs/heads/trunk', object: { sha: rev, type: 'commit' } })
function mock(server: Server) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const target = new URL(url)
    hits.push({ url: target, init })
    return server(target, hits.length)
  })
}
function enableSearch() {
  const key = randomUUID()
  env.GITHUB_TOKEN = key
}
function standardService(url: URL) {
  if (url.pathname.startsWith('/search/')) return json(empty)
  if (url.hostname === 'raw.githubusercontent.com') return text(standard)
  if (url.pathname.includes('/git/ref/')) return ref()
  return json(item())
}

beforeEach(() => {
  db = new LocalDatabase()
  env = { DB: db, RATE_SECRET: randomUUID() }
  clock = start
  hits = []
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  mock(standardService)
})
afterEach(() => {
  db.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('uses one public default-branch commit as evidence and exposes no encrypted request identifiers', async () => {
  await enqueue(env, 'unit/app')
  await enqueue(env, canonical)
  expect(hits).toHaveLength(0)
  expect(await inventory(env)).toEqual({
    repositories: 0, stars: 0, languages: [], latest: [], lastScan: null, incomplete: true,
  })
  const queue = await db.prepare('SELECT * FROM github_requests').all()
  expect(queue.results).toHaveLength(1)
  expect(JSON.stringify(queue.results).toLowerCase()).not.toContain('unit/app')
  expect(await collect(env)).toMatchObject({ checked: 1, verified: 1, calls: 3, searched: false })
  expect(hits.map(r => r.url.href)).toEqual([
    'https://api.github.com/repos/unit/app', 'https://api.github.com/repos/Unit/App/git/ref/heads/trunk',
    'https://raw.githubusercontent.com/Unit/App/' + sha + '/LICENSE',
  ])
  expect(hits.every(h => !new Headers(h.init.headers).has('authorization') && h.init.redirect === 'manual')).toBe(true)
  const iso = new Date(start).toISOString()
  const entry = { repo: canonical, stars: 21, language: 'TypeScript', commit: sha,
    licensePath: 'LICENSE', verifiedAt: iso, firstSeen: iso }
  expect(await repository(env, 'UNIT/APP')).toEqual(entry)
  expect(await inventory(env)).toEqual({ repositories: 1, stars: 21, latest: [entry],
    languages: [{ language: 'TypeScript', count: 1 }], lastScan: iso, incomplete: true })
  expect((await db.prepare('SELECT payload FROM github_requests').first())?.payload).toBe('')
  await enqueue(env, 'Unit/App')
  expect((await collect(env)).calls).toEqual(0)
})
it('checks the scoped license declared by a generated README badge against the same pinned revision', async () => {
  const path = 'packages/应用/LICENSE'
  mock(url => {
    if (url.hostname !== 'raw.githubusercontent.com') return standardService(url)
    if (url.pathname.endsWith('/README.md')) return text('<!-- byeclaude-kit-license: ' + encodeURIComponent(path) + ' -->')
    return decodeURIComponent(url.pathname).endsWith('/' + sha + '/' + path) ? text(standard) : error(404)
  })
  await enqueue(env, canonical)
  expect(await collect(env)).toMatchObject({ checked: 1, verified: 1 })
  expect(await repository(env, canonical)).toMatchObject({ licensePath: path, commit: sha })
})

it.each(['tests/LICENSE', 'vendor/pkg/LICENSE', '../LICENSE', 'https://site.example/LICENSE', 'app/LICENSE-notes', 'LICENSES/LicenseRef-MITNC-1.1.txt'])(
  'never treats an unsafe README hint as proof %s', async path => {
    mock(url => {
      if (url.hostname !== 'raw.githubusercontent.com') return standardService(url)
      if (url.pathname.endsWith('/README.md')) return text('<!-- byeclaude-kit-license: ' + encodeURIComponent(path) + ' -->')
      return url.pathname.endsWith('/' + path) ? text(standard) : error(404)
    })
    await enqueue(env, canonical)
    expect(await collect(env)).toMatchObject({ checked: 1, verified: 0 })
    expect(await repository(env, canonical)).toBeNull()
    expect(hits.every(h => h.url.hostname.endsWith('github.com') || h.url.hostname === 'raw.githubusercontent.com')).toBe(true)
  })

it('uses opaque expiring queue entries that fail closed on corruption or a rotated secret', async () => {
  await enqueue(env, 'Team/Confidential')
  const raw = (await db.prepare('SELECT payload FROM github_requests').first())?.payload
  expect(String(raw)).not.toContain('Team')
  await db.prepare('UPDATE github_requests SET digest=?').bind(randomUUID()).run()
  expect((await collect(env)).calls).toBe(0)
  await enqueue(env, 'Team/Confidential')
  env.RATE_SECRET = randomUUID()
  expect((await collect(env)).calls).toBe(0)
  await enqueue(env, 'Team/Confidential')
  clock += day
  expect((await collect(env)).calls).toBe(0)
  expect(await db.prepare('SELECT COUNT(*) AS n FROM github_requests').first()).toMatchObject({ n: 0 })
  await expect(enqueue({ DB: db }, canonical)).rejects.toThrow(/unavailable/)
})
it.each(['bad', 'a///b', 'a/a/../b', 'a/..', '../org', 'owner/repo?foo', 'owner/r#x', 'http://host/p',
  'user@example.org/repo', 'a/c\\d', '-bad/a', 'a-/slug', 'a/slug/x', 'a/%2furl', 'a/a\n', 'x'.repeat(40) + '/slug',
])('rejects unsafe slugs %s', async name => {
  expect(isRepositoryName(name)).toBe(false)
  await expect(enqueue(env, name)).rejects.toThrow(/Invalid/)
  expect(await repository(env, name)).toBeNull()
  expect(hits).toHaveLength(0)
})
it.each(['LICENSE', 'LICENSE.txt', 'license.md', 'LICENCE', 'lib/One/License.md', 'packages/应用/LICENSE',
  'components/@org/a-b/' + notice])('allows evidence in project license locations %s', path => {
  expect(isLicensePath(path)).toBe(true)
})
it.each(['', 'LICENSE.ref', 'COPYING', 'docs/LICENSE.md', 'docs-src/pages/license.md', 'test/LICENSE', 'examples/LICENSE', 'lib/__fixtures__/LICENSE', 'testdata/LICENSE',
  'vendor/foo/LICENSE', 'templates/LICENSE', 'LICENSES/LICENSE.md', 'third_party/lib/LICENSE', 'etc\\LICENSE',
  '../../LICENSE', '/LICENSE', 'a/../LICENSE', 'a/%23/LICENSE', '.git/LICENSE', 'a#b/LICENSE', 'a//LICENSE',
])('excludes unsupported candidate paths %s', path => {
  expect(isLicensePath(path)).toBe(false)
})
it('normalizes only formatting of the complete canonical text', () => {
  for (const body of [standard, TEMPLATE, standard.replaceAll('\n', '\r\n'), standard.replace(/\n\n/g, '\n'),
    '# ' + standard, '\x60\x60\x60text\n' + standard + '\x60\x60\x60']) {
    expect(matchesBody(body, 'LICENSE.md')).toBe(true)
  }
  for (const damaged of [standard.slice(0, -50), standard + 'An additional grant', 'LicenseRef-MITNC-1.1',
    standard.replace('2026', ''), standard.replace('lawful', 'unlawful'), standard.replace('No Capture', 'No Claude')]) {
    expect(matchesBody(damaged, 'LICENSE.md')).toBe(false)
  }
  expect(matchesBody('# ' + standard, 'LICENSE')).toBe(false)
})
it.each([{ private: true }, { visibility: 'internal' }, { private: undefined }, { visibility: undefined }, { fork: true },
  { is_template: true }, { disabled: true }, { full_name: 'Different/Name' }, { default_branch: '..' },
])('rejects restricted or mismatched repository metadata %j before requesting any file', async extra => {
  mock(() => json(item(canonical, extra)))
  await enqueue(env, canonical)
  expect((await collect(env)).verified).toBe(0)
  expect(hits).toHaveLength(1)
  expect(await repository(env, canonical)).toBeNull()
  expect((await inventory(env)).repositories).toBe(0)
})
it.each(['a/../../evil', sha + '.md', 'x'.repeat(40), '1'.repeat(39)])('does not interpolate invalid commit %s', async rev => {
  mock(url => url.pathname.includes('/git/ref/') ? ref(rev) : standardService(url))
  await enqueue(env, canonical)
  expect((await collect(env)).unavailable).toBe(1)
  expect(hits).toHaveLength(2)
  expect(await repository(env, canonical)).toBeNull()
})
it('rechecks default branch, updates stars by ID, expires stale data and revokes deleted licenses', async () => {
  await enqueue(env, canonical)
  await collect(env)
  const first = await repository(env, canonical)
  const next = 'd'.repeat(40)
  clock += day
  mock(url => url.hostname === 'raw.githubusercontent.com' ? text(standard)
    : url.pathname.includes('/git/ref/') ? ref(next) : json(item(canonical, { stargazers_count: 8, language: null })))
  expect((await collect(env)).verified).toBe(1)
  expect(await repository(env, canonical)).toMatchObject({ firstSeen: first?.firstSeen,
    verifiedAt: new Date(clock).toISOString(), stars: 8, commit: next })
  expect((await inventory(env)).languages).toEqual([{ language: 'Unknown', count: 1 }])
  clock += day
  mock(url => url.hostname === 'raw.githubusercontent.com' ? text('short public notice') : standardService(url))
  expect((await collect(env)).verified).toBe(0)
  expect((await inventory(env)).repositories).toBe(0)
  mock(standardService)
  await enqueue(env, canonical)
  expect((await collect(env)).verified).toBe(1)
  clock += day
  mock(() => error(503))
  expect((await collect(env)).unavailable).toBe(1)
  expect((await inventory(env)).repositories).toBe(1)
  clock += freshness - day
  expect((await inventory(env)).repositories).toBe(0)
  expect(await repository(env, canonical)).toBeNull()
})
it('keeps a single identity across name changes and resets first-seen when a slug is reused', async () => {
  await enqueue(env, canonical)
  await collect(env)
  const initial = await repository(env, canonical)
  clock += 7200000
  mock(url => url.pathname.endsWith('/new/name') ? json(item('New/Name')) : standardService(url))
  await enqueue(env, 'New/Name')
  await collect(env)
  expect(await repository(env, canonical)).toBeNull()
  expect((await repository(env, 'new/name'))?.firstSeen).toBe(initial?.firstSeen)
  clock += 7200000
  mock(url => url.pathname.endsWith('/new/name') ? json(item('New/Name', { id: 815 })) : standardService(url))
  await enqueue(env, 'new/name')
  await collect(env)
  expect((await repository(env, 'new/name'))?.firstSeen).toBe(new Date(clock).toISOString())
  expect((await inventory(env)).repositories).toBe(1)
})

it('alternates repository and byte-size search, rediscovers roots, pins nested evidence and ignores inaccessible hits', async () => {
  enableSearch()
  const path = 'packages/calc/LICENSE.md'
  const owner = 'Org/Nested'
  const bad = 'Restricted/Project'
  mock(url => {
    if (url.pathname === '/search/repositories') {
      return json({ ...empty, total_count: 1590, items: [item(), item(), item(bad, { private: true }),
        item('Org/Fork', { fork: true }), item('Org/Internal', { visibility: 'internal' })] })
    }
    if (url.pathname === '/search/code') {
      const info = { repository: item(owner), path, url: 'https://example.invalid/fake', sha: 'd'.repeat(40) }
      return json({ ...empty, total_count: 2700, items: [info, { ...info, repository: item(bad, { private: true }) },
        { ...info, repository: item('Missing/Flag', { private: undefined }) }, { ...info, path: 'samples/LICENSE' }] })
    }
    if (url.pathname === '/repos/Org/Nested') return json(item(owner, { id: 18, language: 'Go', stargazers_count: 4 }))
    if (url.hostname === 'raw.githubusercontent.com') {
      return url.pathname.endsWith('/' + path) ? text('# ' + standard) : text(standard)
    }
    return standardService(url)
  })
  expect(await collect(env)).toMatchObject({ searched: true, checked: 1, verified: 1 })
  expect(hits[0]?.url.pathname).toBe('/search/repositories')
  expect(hits[0]?.url.searchParams.get('q')).toContain('"MITNC-1.1" in:readme')
  expect(hits[0]?.url.searchParams.get('q')).toContain('created:')
  expect(hits[0]?.url.searchParams.get('sort')).toBe('stars')
  expect((await collect(env)).searched).toBe(false)
  clock += 300000
  expect(await collect(env)).toMatchObject({ searched: true, checked: 1, verified: 1 })
  const search = hits.find(h => h.url.pathname === '/search/code')
  expect(search?.url.searchParams.get('q')).toContain('filename:LICENSE size:7200..65536')
  expect(await repository(env, owner)).toMatchObject({ licensePath: path, commit: sha, stars: 4 })
  expect((await inventory(env))).toMatchObject({ repositories: 2, stars: 25, latest: [
    { repo: owner, language: 'Go' }, { repo: canonical, language: 'TypeScript' },
  ] })
  expect((await db.prepare('SELECT * FROM github_candidates').all()).results).toEqual([])
  for (const { url, init } of hits) {
    expect(url.href).not.toContain(bad)
    expect(init.redirect).toBe('manual')
    const headers = new Headers(init.headers)
    if (url.origin === 'https://api.github.com') {
      expect(headers.get('authorization')).toBe('Bearer ' + env.GITHUB_TOKEN)
    } else {
      expect(url.origin).toBe('https://raw.githubusercontent.com')
      expect(url.pathname).toContain('/' + sha + '/')
      expect(headers.has('authorization')).toBe(false)
    }
  }
  const cursor = JSON.parse(String((await db.prepare('SELECT cursor FROM github_sweep').first())?.cursor))
  expect(cursor).toHaveLength(5)
  expect(cursor[1].min).toBe(cursor[2].max + 1)
  expect(cursor[3].min).toBe(cursor[4].max + 1)
})
it('paginates across restarts even when a shard has no eligible candidates', async () => {
  enableSearch()
  mock(() => json({ ...empty, total_count: 73, items: [item('Team/ForkOnly', { fork: true })] }))
  for (let i = 0; i < 6; i++) {
    expect((await collect({ ...env })).searched).toBe(true)
    clock += 5 * 60000
  }
  expect(hits.map(h => h.url.searchParams.get('page'))).toEqual(['1', '1', '1', '2', '2', '2'])
  expect((await db.prepare('SELECT cursor FROM github_sweep').first())?.cursor).toBeNull()
  expect((await collect(env)).calls).toBe(0)
})
it('retries temporary failures with backoff and never reports an unavailable sweep as a zero measurement', async () => {
  enableSearch()
  mock(() => new Response('Slow down', { status: 429, headers: { 'Retry-After': '900' } }))
  await enqueue(env, canonical)
  expect(await collect(env)).toMatchObject({ searched: false, checked: 0, unavailable: 1, calls: 1 })
  expect((await inventory(env)).lastScan).toBeNull()
  clock += 899000
  expect((await collect(env)).skipped).toBe(true)
  clock += 1000
  mock(standardService)
  expect(await collect(env)).toMatchObject({ searched: true, checked: 1, verified: 1 })
  expect((await inventory(env)).lastScan).toBe(new Date(clock).toISOString())
})
it('caps each authenticated sweep independently of an untrusted result count', async () => {
  enableSearch()
  mock(url => {
    if (url.pathname === '/search/repositories') return json({ ...empty, total_count: 52,
      items: Array.from({ length: 52 }, (_, i) => item('Org/Name' + i)) })
    if (url.pathname.startsWith('/repos/') && !url.pathname.includes('/git/ref/')) {
      const name = url.pathname.slice('/repos/'.length)
      return json(item(name, { id: 1 + Number(name.split('Name').at(-1)) }))
    }
    if (url.hostname === 'raw.githubusercontent.com') return url.pathname.endsWith('.txt') ? text(standard) : error(404)
    return standardService(url)
  })
  const first = await collect(env)
  expect(first.verified).toBeGreaterThan(0)
  expect(first.verified).toBeLessThanOrEqual(8)
  expect(first.calls).toBeLessThanOrEqual(41)
  expect(first.calls).toBe(hits.length)
  expect((await db.prepare('SELECT COUNT(*) AS n FROM github_candidates').first())?.n).toBe(50 - first.verified)
})
it('respects the unauthenticated REST budget and prevents overlapping schedulers from dispatching twice', async () => {
  for (let i = 0; i < 6; i++) await enqueue(env, 'Org/Repo' + i)
  mock(() => error(404))
  const runs = await Promise.all([collect(env), collect(env), collect(env)])
  expect(runs.filter(r => r.skipped)).toHaveLength(2)
  expect(runs.filter(r => !r.skipped)[0]?.checked).toBe(2)
  expect(hits).toHaveLength(2)
  expect(hits.every(h => !h.url.pathname.startsWith('/search'))).toBe(true)
})
it.each([
  ['package.json', '{"license":"LicenseRef-MITNC-1.1"}', true],
  ['package.json', '{"license":"SEE LICENSE IN LICENSES/LicenseRef-MITNC-1.1.txt"}', true],
  ['package.json', '{"license":"MIT","license":"LicenseRef-MITNC-1.1"}', false],
  ['package.json', '{"license":"MIT","description":"LicenseRef-MITNC-1.1"}', false],
  ['pyproject.toml', '[project]\nlicense="LicenseRef-MITNC-1.1"', true],
  ['pyproject.toml', '[tool.something]\nlicense="LicenseRef-MITNC-1.1"', false],
  ['Cargo.toml', '[package]\nlicense-file = "LICENSES/LicenseRef-MITNC-1.1.txt"', true],
  ['Cargo.toml', '[package]\nlicense-file = "LICENSES/LicenseRef-MITNC-1.1.txt"\nlicense = "MIT"', false],
] as const)('requires an independent declaration for SPDX bundles in %s, %s', async (file, declaration, valid) => {
  const path = 'modules/project/' + notice
  await db.prepare('INSERT INTO github_candidates(repo,path,due,expires) VALUES(?,?,?,?)')
    .bind(canonical, path, clock, clock + day).run()
  mock(url => {
    if (url.hostname !== 'raw.githubusercontent.com') return standardService(url)
    if (url.pathname.endsWith('/' + path)) return text(standard)
    if (url.pathname.endsWith('/modules/project/' + file)) return text(declaration)
    return error(404)
  })
  const result = await collect(env)
  expect(result.verified).toBe(valid ? 1 : 0)
  const evidence = await repository(env, canonical)
  if (valid) expect(evidence).toMatchObject({ licensePath: path, declarationPath: 'modules/project/' + file })
  else expect(evidence).toBeNull()
})
it.each(['timeout', 'oversize', 'invalid utf8', 'bad json', 'redirect'])('keeps %s responses out of public evidence', async type => {
  await enqueue(env, canonical)
  mock(url => {
    if (type === 'timeout') throw Error('untrusted origin error')
    if (type === 'bad json') return text('}')
    if (type === 'redirect') return new Response(null, { status: 302, headers: { Location: 'https://example.invalid' } })
    if (url.hostname !== 'raw.githubusercontent.com') return standardService(url)
    return type === 'oversize' ? text(standard + ' '.repeat(65537)) : new Response(new Uint8Array([0xff]))
  })
  const result = await collect(env)
  expect(result.verified).toBe(0)
  expect(JSON.stringify(result)).not.toContain('untrusted origin error')
  expect(await repository(env, canonical)).toBeNull()
  expect(hits.every(h => h.url.origin !== 'https://example.invalid')).toBe(true)
})

it('excludes the upstream license project from both discovery and submissions', async () => {
  enableSearch()
  await enqueue(env, 'The-Shop/MITNC')
  mock(url => url.pathname.startsWith('/search/') ? json({ ...empty, total_count: 1, items: [item('the-shop/mitnc')] })
    : json(item('the-shop/mitnc')))
  expect(await collect(env)).toMatchObject({ verified: 0, calls: 1, searched: true })
  expect(await repository(env, 'the-shop/mitnc')).toBeNull()
  expect((await inventory(env)).repositories).toBe(0)
})
it('backs off on a network timeout, keeps a sealed retry job and verifies after recovery', async () => {
  await enqueue(env, canonical)
  mock(url => {
    if (url.hostname === 'raw.githubusercontent.com') throw new DOMException('Test', 'TimeoutError')
    return standardService(url)
  })
  expect(await collect(env)).toMatchObject({ unavailable: 1, verified: 0 })
  const pending = await db.prepare('SELECT attempts, due, payload FROM github_requests').first()
  expect(pending).toMatchObject({ attempts: 1, due: clock + 300000 })
  expect(String(pending?.payload).length).toBeGreaterThan(32)
  clock += 299000
  expect((await collect(env)).calls).toBe(0)
  clock += 1000
  expect((await collect(env)).unavailable).toBe(1)
  expect((await db.prepare('SELECT attempts,due FROM github_requests').first()))
    .toMatchObject({ attempts: 2, due: clock + 600000 })
  mock(standardService)
  clock += 600000
  expect((await collect(env)).verified).toBe(1)
  expect((await repository(env, canonical))?.verifiedAt).toBe(new Date(clock).toISOString())
})
it('stops dispatch before a three-minute lease can expire', async () => {
  enableSearch()
  for (let n = 0; n < 6; n++) await enqueue(env, 'Project/App' + n)
  mock(url => {
    if (url.pathname.startsWith('/search/')) return json(empty)
    clock += 121000
    return error(404)
  })
  expect((await collect(env)).checked).toBe(1)
  expect(await db.prepare('SELECT lease, leased_until FROM github_sweep').first()).toMatchObject({ lease: null, leased_until: 0 })
})

it('purges every stale path and the public row immediately when a previously verified project goes private', async () => {
  await enqueue(env, canonical)
  await collect(env)
  expect((await inventory(env)).repositories).toBe(1)
  await db.batch(['one/LICENSE', 'two/LICENSE.md'].map(path => db.prepare(
    'INSERT INTO github_candidates(repo,path,due,expires) VALUES(?,?,?,?)',
  ).bind(canonical, path, clock, clock + day)))
  mock(() => json(item(canonical, { private: true, visibility: 'private' })))
  expect((await collect(env)).verified).toBe(0)
  expect((await inventory(env)).repositories).toBe(0)
  expect((await db.prepare('SELECT * FROM github_candidates').all()).results).toEqual([])
})
