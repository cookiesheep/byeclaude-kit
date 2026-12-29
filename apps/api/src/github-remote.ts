import { isLicensePath, named, readScopeHint } from '../../../packages/shield/src/github-evidence.js'
import { SPDX, licenseText, verifyLicense } from '../../../packages/shield/src/license.js'
import { asString, tomlTables } from '../../../packages/shield/src/toml.js'
import { isRepositoryName } from './github-queue.js'
import type { Env } from './types.js'

const api = 'https://api.github.com/'
const raw = 'https://raw.githubusercontent.com/'
export const day = 86400000
export const freshness = 3 * day
export const budget = 41
export const upstream = 'the-shop/mitnc'
export { isLicensePath } from '../../../packages/shield/src/github-evidence.js'

/** Allow typographical line wrapping, a fenced plain-text copy or a Markdown title.
 * Do not use similarity scoring, SPDX-only evidence or fuzzy paragraph matching. */
export function matchesBody(text: string, path: string): boolean {
  if (verifyLicense(text)) return true
  let body = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').trim()
  if (/\.md$/i.test(path)) {
    const fenced = /^\x60{3}(?:text|plaintext)?\n([\s\S]+)\n\x60{3}$/i.exec(body)
    body = (fenced?.[1] ?? body).replace(/^#{1,6} +/, '')
  }
  const lines = body.split('\n').map(s => s.trim()).filter(Boolean)
  const copyright = lines[3]
  if (!copyright || !copyright.startsWith('Copyright ')) return false
  const flat = (s: string) => s.trim().replace(/[ \r\n\t]+/g, ' ')
  try {
    const canonical = licenseText(copyright)
    return flat(body) === flat(canonical) && verifyLicense(canonical)
  } catch { return false }
}

export interface Proof {
  id: number
  repo: string
  stars: number
  language: string | null
  commit: string
  licensePath: string
  declarationPath?: string
}
export class Retry extends Error {
  constructor(readonly waitUntil = 0) { super('GitHub response unavailable') }
}

const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const pathOf = (path: string) => path.split('/').map(segment => encodeURIComponent(segment)).join('/')
const notFound = new Set([301, 302, 404, 410, 451])
const parse = (text: string) => {
  try { return JSON.parse(text) as unknown } catch { throw new Retry() }
}

async function bounded(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Retry()
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let result = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > limit) throw new Retry()
      result += utf8.decode(chunk.value, { stream: true })
    }
    return result + utf8.decode()
  } finally { await reader.cancel().catch(() => undefined) }
}

function throttle(response: Response) {
  const now = Date.now()
  const retry = Number(response.headers.get('retry-after')) * 1000
  const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000 - now
  const delay = Math.max(60000, Number.isFinite(retry) ? retry : 0, Number.isFinite(reset) ? reset : 0)
  return now + Math.min(2 * 3600000, delay)
}

// A separate LICENSES entry is often a third-party notice. Require a matching
// project declaration at the same revision before counting it as an adoption.
function declares(file: string, text: string): boolean {
  try {
    if (file === 'package.json') {
      const json = parse(text)
      if (!object(json) || !Object.hasOwn(json, 'license') || 'licenses' in json) return false
      // Reject duplicate top-level keys or a nested example field with the same spelling.
      if ((text.match(/"license"\s*:/g) ?? []).length !== 1 || /\\u[0-9a-f]{4}/i.test(text)) return false
      return json.license === SPDX || json.license === 'SEE LICENSE IN ' + named
    }
    const table = file === 'pyproject.toml' ? 'project' : 'package'
    const licenses = tomlTables(text).flatMap(t => t.fields.flatMap(f => {
      const [scope, key, ...rest] = [...t.path, ...f.path]
      if (scope !== table || (key !== 'license' && key !== 'license-file')) return []
      if (t.array || rest.length || f.value.length !== 1) return [false]
      const value = asString(f.value[0]!)
      return [key === 'license' ? value === SPDX : table === 'package' && value === named]
    }))
    return licenses.length === 1 && licenses[0] === true
  } catch { return false }
}

export class GitHub {
  calls = 0
  readonly authenticated: boolean
  private readonly env: Env
  constructor(env: Env) {
    this.env = env
    this.authenticated = !!env.GITHUB_TOKEN
  }

  private async read(endpoint: string, limit: number) {
    if (++this.calls > budget) throw new Retry()
    const headers = new Headers({ 'User-Agent': 'byeclaude-kit-observatory' })
    if (endpoint.startsWith(api)) {
      headers.set('Accept', 'application/vnd.github+json')
      headers.set('X-GitHub-Api-Version', '2026-03-10')
      if (this.env.GITHUB_TOKEN) headers.set('Authorization', 'Bearer ' + this.env.GITHUB_TOKEN)
    } else if (!endpoint.startsWith(raw)) throw new Retry()
    // Ignore every URL in API responses. No secrets, cookies or redirects to raw/blob hosts.
    try {
      const response = await fetch(endpoint, { headers, redirect: 'manual', signal: AbortSignal.timeout(7000) })
      if (response.status !== 200) {
        await response.body?.cancel()
        if (notFound.has(response.status) || response.status === 409) return null
        if (response.status === 403 || response.status === 429 || response.status === 401) {
          throw new Retry(throttle(response))
        }
        throw new Retry()
      }
      return await bounded(response, limit)
    } catch (e) {
      if (e instanceof Retry) throw e
      throw new Retry()
    }
  }

  async search(kind: 'code' | 'repositories', q: string, page: number, perPage: number) {
    if (!this.authenticated) throw new Retry()
    const params = new URLSearchParams({ q, page: String(page), per_page: String(perPage) })
    if (kind === 'repositories') params.set('sort', 'stars')
    const text = await this.read(api + 'search/' + kind + '?' + params, 2 * 1024 * 1024)
    if (!text) throw new Retry()
    const data = parse(text)
    if (!object(data) || !Array.isArray(data.items) || typeof data.total_count !== 'number'
      || !Number.isSafeInteger(data.total_count) || data.total_count < 0) throw new Retry()
    const candidates = new Map<string, { repo: string, path: string }>()
    for (const item of data.items.slice(0, perPage)) {
      if (!object(item)) continue
      const info = kind === 'code' ? item.repository : item
      const path = kind === 'code' ? item.path : ''
      if (!object(info) || info.private !== false || info.fork === true || info.is_template === true ||
          (info.visibility !== undefined && info.visibility !== 'public') || typeof info.full_name !== 'string' ||
          !isRepositoryName(info.full_name) || info.full_name.toLowerCase() === upstream ||
          typeof path !== 'string' || (kind === 'code' && !isLicensePath(path))) continue
      const repo = info.full_name
      candidates.set(repo.toLowerCase() + '/' + path, { repo, path })
    }
    return { candidates: [...candidates.values()], total: data.total_count, partial: data.incomplete_results !== false }
  }

  // A missing individual license need not invalidate other scopes. If the repo
  // itself is no longer eligible, purge all queued paths and any existing proof.
  async verify(name: string, path: string): Promise<Proof | null | 'retire'> {
    if (!isRepositoryName(name) || name.toLowerCase() === upstream || (path && !isLicensePath(path))) return null
    const metadata = await this.read(api + 'repos/' + name, 256 * 1024)
    if (!metadata) return 'retire'
    const data = parse(metadata)
    if (!object(data)) throw new Retry()
    const { id, full_name: repo, private: priv, visibility, fork, is_template: template,
      default_branch: branch, stargazers_count: stars, language } = data
    if (priv !== false || visibility !== 'public' || fork !== false || template === true || data.disabled === true) return 'retire'
    if (typeof repo !== 'string' || !isRepositoryName(repo) || repo.toLowerCase() !== name.toLowerCase()) return 'retire'
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || typeof stars !== 'number' ||
        !Number.isSafeInteger(stars) || stars < 0 || (language !== null && (typeof language !== 'string' ||
        language.length > 128 || /[\p{Cc}\p{Cf}<>]/u.test(language)))) throw new Retry()
    if (typeof branch !== 'string' || !branch || branch.length > 512 || /[\\\p{Cc}]/u.test(branch)
      || branch.split('/').some(p => !p || p === '.' || p === '..')) return null
    const ref = await this.read(api + 'repos/' + repo + '/git/ref/heads/' + pathOf(branch), 65536)
    if (!ref) return null
    const head = parse(ref)
    if (!object(head) || head.ref !== 'refs/heads/' + branch || !object(head.object) || head.object.type !== 'commit'
        || typeof head.object.sha !== 'string' || !/^[0-9a-f]{40}$/.test(head.object.sha)) throw new Retry()
    const commit = head.object.sha
    const prefix = raw + repo + '/' + commit + '/'
    const result = { id, repo, stars, language, commit }
    const options = path ? [path] : ['LICENSE', 'LICENSE.md', 'LICENSE.txt']
    for (const licensePath of options) {
      const text = await this.read(prefix + pathOf(licensePath), 65536)
      if (text === null || !matchesBody(text, licensePath)) continue
      if (!licensePath.endsWith(named)) return { ...result, licensePath }
      const folder = licensePath.slice(0, -named.length)
      for (const file of ['package.json', 'pyproject.toml', 'Cargo.toml']) {
        const declarationPath = folder + file
        const content = await this.read(prefix + pathOf(declarationPath), 131072)
        if (content && declares(file, content)) return { ...result, licensePath, declarationPath }
      }
    }
    if (!path) {
      // A mixed-license project can point to its scoped LICENSE from its root README.
      // The URL authority, commit and allowed file locations stay under our control.
      const readme = await this.read(prefix + 'README.md', 512 * 1024)
      const licensePath = readme && readScopeHint(readme)
      if (licensePath) {
        const text = await this.read(prefix + pathOf(licensePath), 65536)
        if (text !== null && matchesBody(text, licensePath)) return { ...result, licensePath }
      }
    }
    return null
  }
}
