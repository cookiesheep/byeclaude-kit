import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join, posix } from 'node:path'
import { readRegular } from '../../core/src/snapshot-io.js'
import { Inventory, relativeFile, type DependencyFinding, type DependencyReport } from './dependencies-data.js'
import { scanLocks } from './dependencies-locks.js'
import { scanNpm } from './dependencies-npm.js'

export { assessLicense, licenseChannels } from './dependencies-license.js'
export type { DependencyFinding, DependencyReport } from './dependencies-data.js'
export type { DependencyScope, DependencySeverity, LicenseRisk, ChannelFinding } from './dependencies-license.js'

interface DependencyOptions { installed?: boolean }
export interface DependencyDelta {
  added: DependencyFinding[]
  removed: DependencyFinding[]
  changed: { before: DependencyFinding, after: DependencyFinding }[]
  risks: DependencyFinding[]
}

const ignored = new Set(['.git', '.hg', '.svn', '.next', '.cache', '.turbo', '.omx', '.tox', '.mypy_cache',
  '.pytest_cache', '__pycache__', 'dist', 'target', 'build', 'coverage', '.claude', '.codex', '.ssh'])
const names = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock',
  'Cargo.toml', 'Cargo.lock', 'cargo-metadata.json', 'pyproject.toml', 'Pipfile.lock', 'uv.lock', 'poetry.lock', 'pdm.lock'])
const isEnvironment = (p: string) => /^(?:\.?venv|env|site-packages)$/i.test(p)
const maxFiles = 32768
const maxSize = 64 * 1024 * 1024
const maxBatch = 192 * 1024 * 1024

/** Accept only relative Git paths. Read installed package metadata, never dependency source or hooks. */
export function isDependencyFile(path: string): boolean {
  path = path.replaceAll('\\', '/')
  if (!relativeFile(path)) return false
  const folders = path.split('/')
  const file = folders.pop()!
  if (folders.some(p => ignored.has(p) || p.startsWith('.byeclaude'))) return false
  if (folders.includes('node_modules')) return file === 'package.json' && /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path)
  if (folders.some(isEnvironment)) return /(?:^|\/)site-packages\/[^/]+\.(?:dist|egg)-info\/(?:METADATA|PKG-INFO)$/i.test(path)
  if (folders.includes('vendor')) return /(?:^|\/)vendor\/[^/]+\/Cargo\.toml$/.test(path)
  return names.has(file) || /^requirements[-.\w]*\.txt$/i.test(file) || /^pylock(?:\.[\w.-]+)?\.toml$/.test(file)
}

function parse(inv: Inventory) {
  scanNpm(inv)
  scanLocks(inv)
  return inv.report()
}

export function auditDependencyFiles(files: ReadonlyMap<string, string>): DependencyReport {
  const selected = new Map<string, string>()
  const inv = new Inventory(selected)
  let size = 0
  for (const [file, text] of files) {
    if (!isDependencyFile(file)) continue
    const length = Buffer.byteLength(text)
    if (length > maxSize || size + length > maxBatch || selected.size >= maxFiles) {
      inv.warn('Skipped dependency metadata exceeding audit limits.')
      continue
    }
    selected.set(file.replaceAll('\\', '/'), text)
    size += length
  }
  return parse(inv)
}

function descend(relative: string, installed: boolean) {
  const parts = relative.split('/')
  const name = parts.at(-1)!
  if (ignored.has(name) || name.startsWith('.byeclaude') || !relativeFile(relative)) return false
  const vendor = parts.indexOf('vendor')
  if (vendor >= 0) return parts.length - vendor <= 2
  const modules = parts.lastIndexOf('node_modules')
  if (modules >= 0) {
    if (!installed) return false
    const tail = parts.slice(modules + 1)
    if (tail[0] === '.pnpm') return tail.length <= 2
    return tail.length <= (tail[0]?.startsWith('@') ? 2 : 1)
  }
  const env = parts.findIndex(isEnvironment)
  if (env < 0) return true
  if (!installed) return false
  return env === parts.length - 1 || /^(?:lib|python[\d.]+|site-packages|.+\.(?:dist|egg)-info)$/i.test(name)
}

export function auditDependencies(root: string, options: DependencyOptions = {}): DependencyReport {
  const folder = realpathSync.native(root)
  if (!lstatSync(folder).isDirectory()) throw Error('Expected a dependency audit directory')
  const files = new Map<string, string>()
  const inv = new Inventory(files)
  const queue = ['']
  let visited = 0, total = 0
  while (queue.length) {
    const dir = queue.pop()!
    let entries
    try { entries = readdirSync(join(folder, dir), { withFileTypes: true }) }
    catch { inv.warn('Some dependency directories were inaccessible.'); continue }
    for (const entry of entries) {
      if (++visited > 250000 || files.size >= maxFiles || total >= maxBatch) {
        inv.warn('Dependency audit stopped at its file or byte limit.')
        return parse(inv)
      }
      const rel = posix.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        if (isDependencyFile(rel)) inv.warn('Linked dependency metadata was skipped.')
        continue
      }
      if (entry.isDirectory()) {
        if (rel.split('/').length > 48) inv.warn('A deep dependency subtree was skipped.')
        else if (descend(rel, options.installed !== false)) queue.push(rel)
        continue
      }
      if (!entry.isFile() || !isDependencyFile(rel)) continue
      try {
        const file = join(folder, rel)
        const stat = lstatSync(file)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxSize || total + stat.size > maxBatch) {
          inv.warn('Skipped linked or oversized dependency metadata.')
          continue
        }
        const content = readRegular(file)
        if (!content || content.links !== 1) { inv.warn('Missing or linked dependency metadata.'); continue }
        total += content.data.length
        files.set(rel, new TextDecoder('utf-8', { fatal: true }).decode(content.data))
      } catch { inv.warn('Some dependency metadata was inaccessible or invalid.') }
    }
  }
  return parse(inv)
}

function group(list: DependencyFinding[]) {
  const sorted = new Map<string, DependencyFinding[]>()
  for (const item of list) {
    const key = [item.unit, item.ecosystem, item.name].join('\0')
    const items = sorted.get(key) ?? []
    items.push(item)
    sorted.set(key, items)
  }
  return sorted
}

function unchanged(a: DependencyFinding, b: DependencyFinding) {
  return a.version === b.version && a.scope === b.scope && a.license === b.license &&
    a.direct === b.direct && a.severity === b.severity
}

/** Compare matching versions first so adding a second version does not re-label the existing one. */
export function compareDependencies(before: DependencyReport, after: DependencyReport): DependencyDelta {
  const a = group(before.dependencies)
  const b = group(after.dependencies)
  const delta: DependencyDelta = { added: [], removed: [], changed: [], risks: [] }
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const previous = new Map((a.get(key) ?? []).map(item => [item.version, item]))
    const later: DependencyFinding[] = []
    for (const item of b.get(key) ?? []) {
      const old = previous.get(item.version)
      if (!old) later.push(item)
      else {
        previous.delete(item.version)
        if (!unchanged(old, item)) delta.changed.push({ before: old, after: item })
      }
    }
    const earlier = [...previous.values()]
    const matched = Math.min(earlier.length, later.length)
    for (let i = 0; i < matched; i++) delta.changed.push({ before: earlier[i]!, after: later[i]! })
    for (const item of later.slice(matched)) delta.added.push(item)
    for (const item of earlier.slice(matched)) delta.removed.push(item)
  }
  delta.risks = [...delta.added, ...delta.changed.map(item => item.after)].filter(dep => dep.severity !== 'low')
  return delta
}
