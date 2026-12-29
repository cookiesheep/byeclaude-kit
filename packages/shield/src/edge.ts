import { join, resolve } from 'node:path'
import { digest, localPath, readRegular, SnapshotConflict } from '../../core/src/snapshot-io.js'
import type { FileChange } from '../../core/src/snapshot.js'
import { agents, type EdgeOptions } from './edge-snapshot.js'
import { guardSource, guardTypes, nextAdapter, worker } from './edge-runtime.js'
import { guide, nginxHttp, nginxRefresh, nginxServer } from './edge-nginx.js'

export type { EdgeOptions }
export { BOTS_CHECKED, BOTS_PREFIXES, BOTS_PUBLISHED, BOTS_URL } from './edge-snapshot.js'

const start = '# BEGIN byeclaude-kit'
const end = '# END byeclaude-kit'
const agentNames = agents({ blockSearch: true, blockUser: true })

function block(names: string[], newline: string) {
  return [start, names.map(name => 'User-agent: ' + name + newline + 'Disallow: /').join(newline + newline),
    end, ''].join(newline)
}

function stripManaged(text: string, newline: string) {
  const from = text.indexOf(start)
  if (from < 0 && !text.includes(end)) return text
  const to = text.indexOf(end)
  const after = to + end.length + newline.length
  const existing = text.slice(from, after)
  if (from < 0 || to <= from || (from && !text.slice(0, from).endsWith(newline)) ||
     text.lastIndexOf(start) !== from || text.lastIndexOf(end) !== to) {
    throw new SnapshotConflict('Ambiguous managed block in robots.txt')
  }
  for (let mask = 1; mask < 8; mask++) {
    const possible = agentNames.filter((_, i) => mask & (1 << i))
    if (existing === block(possible, newline)) return text.slice(0, from) + text.slice(after)
  }
  throw new SnapshotConflict('Edited managed rules in robots.txt. Review them before regeneration.')
}

export function mergeRobots(text: string, options: EdgeOptions = {}) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const existing = stripManaged(text, newline)
  const desired = agents(options)
  const blocked = new Set<string>()
  let current: string[] = []
  let pendingGroup = false
  let afterRules = false
  let full = false
  let exception = false
  function finish() {
    if (current.length && (!full || exception)) {
      throw new SnapshotConflict('Conflicting explicit crawler policy in robots.txt. Resolve it before applying.')
    }
    for (const name of current) blocked.add(name)
    current = []
    afterRules = full = exception = false
  }
  for (const raw of existing.split(/\r\n?|\n/)) {
    const line = raw.split('#', 1)[0]!.trim()
    const split = line.indexOf(':')
    if (split < 0) continue
    const key = line.slice(0, split).trim().toLowerCase()
    const value = line.slice(split + 1).trim()
    if (key === 'user-agent') {
      if (afterRules) finish()
      pendingGroup = true
      const agent = desired.find(name => name.toLowerCase() === value.toLowerCase())
      if (agent) current.push(agent)
    } else if (key === 'allow' || key === 'disallow') {
      afterRules = true
      pendingGroup = false
      if (key === 'disallow' && value === '/') full = true
      if (key === 'allow' && value && !['/robots.txt$', '/.well-known/tdmrep.json$'].includes(value)) exception = true
    }
  }
  finish()
  const missing = desired.filter(name => !blocked.has(name))
  if (!missing.length) return existing
  if (pendingGroup) throw new SnapshotConflict('Incomplete group in robots.txt. Appending could change its meaning.')
  const separator = !existing || existing.endsWith(newline + newline) ? '' :
    existing.endsWith(newline) ? newline : newline + newline
  const result = existing + separator + block(missing, newline)
  if (Buffer.byteLength(result) > 500 * 1024) throw Error('robots.txt would exceed the 500 KiB crawler parsing floor')
  return result
}

export function mergeReservation(text: string) {
  const rule = { location: '/', 'tdm-reservation': 1 }
  if (!text.trim()) return JSON.stringify([rule], null, 2) + '\n'
  let value: unknown
  try { value = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { throw Error('Invalid TDMRep JSON') }
  if (!Array.isArray(value) || !value.every(item => item && typeof item === 'object' &&
    typeof item.location === 'string' && item.location.startsWith('/') && item['tdm-reservation'] === 1 &&
    (!('tdm-policy' in item) || typeof item['tdm-policy'] === 'string'))) {
    throw new SnapshotConflict('Existing TDMRep exceptions or malformed rules require manual review')
  }
  if (value.some(item => item.location === '/')) return text
  // Keep narrower paths and their policies earlier in the first-match list.
  const index = text.lastIndexOf(']')
  const head = text.slice(0, index).trimEnd()
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  return head + (value.length ? ',' : '') + newline + '  ' + JSON.stringify(rule) + newline + text.slice(index)
}

function generated(file: string, content: string, previous: string | undefined) {
  // Never replace a deployment edited by the site owner.
  const header = (hash: string) => {
    const note = 'byeclaude-kit generated · sha256=' + hash
    if (file.endsWith('.md')) return '<!-- ' + note + ' -->'
    return (file.endsWith('.conf') ? '# ' : '// ') + note
  }
  if (previous !== undefined) {
    const n = previous.indexOf('\n')
    if (n < 0 || previous.slice(0, n) !== header(digest(previous.slice(n + 1)))) {
      throw new SnapshotConflict('Existing or edited edge template. Choose an empty location or reconcile it first.')
    }
  }
  return header(digest(content)) + '\n' + content
}

export function planEdge(root: string, options: EdgeOptions = {}) {
  const base = localPath(resolve(root))
  const changes: FileChange[] = []
  const warnings = [
    'Site controls require ownership of the hostname. Repository files cannot set robots policy for github.com.',
    'Deploy only the public policy files at the site root. Use the adjacent edge templates on trusted infrastructure.',
  ]
  function add(relative: string, edit: (text: string | undefined) => string) {
    const path = join(base, relative)
    const file = readRegular(path)
    if (file && file.links > 1) throw new SnapshotConflict('Refusing multiply-linked edge file')
    const previous = file ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.data) : undefined
    if (previous?.includes('\0')) throw Error('Binary file in edge policy location')
    const data = edit(previous)
    if (data === previous) return
    changes.push({ path, data, kind: 'edge', beforeHash: file?.hash ?? null, mode: file?.mode ?? 0o644 })
  }
  add('robots.txt', text => mergeRobots(text ?? '', options))
  add('.well-known/tdmrep.json', text => mergeReservation(text ?? ''))
  const templates = {
    'guard.mjs': guardSource(options), 'guard.d.mts': guardTypes, 'worker.mjs': worker,
    'middleware.ts': nextAdapter('middleware'), 'proxy.ts': nextAdapter('proxy'),
    'nginx-http.conf': nginxHttp(options), 'nginx-server.conf': nginxServer,
    'refresh-nginx.mjs': nginxRefresh(options), 'README.md': guide(options),
  }
  for (const [name, body] of Object.entries(templates)) {
    add('byeclaude-edge/' + name, existing => generated(name, body, existing))
  }
  return { changes, warnings }
}
