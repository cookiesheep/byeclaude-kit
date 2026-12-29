import { posix } from 'node:path'
import { looksSensitive } from '../../core/src/sensitive.js'
import {
  assessLicense, licenseChannels, type ChannelFinding, type DependencyScope, type DependencySeverity, type LicenseRisk,
} from './dependencies-license.js'

export interface DependencyFinding extends LicenseRisk {
  ecosystem: 'npm' | 'cargo' | 'python'
  name: string
  version: string
  license: string | null
  source: string
  unit: string
  scope: DependencyScope
  direct: boolean
}
export interface DependencyReport {
  dependencies: DependencyFinding[]
  channels: ChannelFinding[]
  warnings: string[]
  summary: Record<DependencySeverity, number>
}
export type Dict = Record<string, unknown>
export const object = (x: unknown): x is Dict => !!x && typeof x === 'object' && !Array.isArray(x)
export const fields = (x: unknown) => object(x) ? Object.entries(x) : []
export const records = (x: unknown) => Array.isArray(x) ? x.filter(object) : []
export const string = (x: unknown) => typeof x === 'string' ? x : ''
export const cleanName = (name: string) => /^(?:@[\w.-]+\/)?[\w][\w.-]{0,212}$/.test(name) && !looksSensitive(name)
export const base = (file: string) => posix.dirname(file)
export const relativeFile = (s: string) => !!s && s.length <= 2048 && !/[\p{Cc}\\:]/u.test(s) &&
  s.split('/').every(p => p !== '..' && p !== '.' && p !== '') && !looksSensitive(s)
export const pyName = (name: string) => name.toLowerCase().replace(/[._-]+/g, '-')
export const scopeRank: Record<DependencyScope, number> = { runtime: 3, optional: 2, development: 1, unknown: 0 }
export const strongest = (one: DependencyScope | undefined, two: DependencyScope) =>
  one && scopeRank[one] > scopeRank[two] ? one : two

/** Resolve only local, non-secret display metadata. Do not surface registry URLs, paths or arbitrary text. */
export function version(value: unknown) {
  const raw = string(value).trim()
  return raw && raw.length < 100 && /^[\d\w~^*+=!<>,|. -]+$/.test(raw) && !looksSensitive(raw) ? raw : '?'
}

export function license(value: unknown): string | null {
  if (object(value)) value = value.type ?? value.text
  if (Array.isArray(value)) {
    const list = value.slice(0, 16).flatMap(item => {
      const raw = object(item) ? item.type : item
      return typeof raw === 'string' ? [raw] : []
    })
    if (list.length !== value.length) return null
    value = list.length > 1 ? '(' + list.join(' OR ') + ')' : list[0]
  }
  const text = string(value).trim()
  if (!text || text.length > 1024 || !/^[a-z0-9() _.,:+\/-]+$/i.test(text) ||
    /:\/|\/{2}|^\/|\.{2}\/|SEE LICEN[CS]E IN|^(?:NONE|NOASSERTION|UNKNOWN)$/i.test(text) || looksSensitive(text)) return null
  return text
}

type Candidate = Omit<DependencyFinding, keyof LicenseRisk>
export class Inventory {
  private readonly items = new Map<string, DependencyFinding>()
  readonly notes = new Set<string>()
  readonly files: ReadonlyMap<string, string>
  constructor(files: ReadonlyMap<string, string>) { this.files = files }
  warn(reason: string) { if (this.notes.size < 100) this.notes.add(reason) }
  json(file: string) {
    const contents = this.files.get(file)
    if (!contents) return
    try {
      const data: unknown = JSON.parse(contents.replace(/^\uFEFF/, ''))
      if (object(data)) return data
    } catch { /* report below */ }
    this.warn('Invalid JSON dependency metadata in ' + file)
    return undefined
  }
  add(candidate: Candidate) {
    if (!cleanName(candidate.name)) {
      this.warn('Some nonstandard dependency names could not be identified.')
      return
    }
    const key = [candidate.unit, candidate.ecosystem, candidate.name, candidate.version].join('\0')
    const stored = this.items.get(key)
    const scope = strongest(stored?.scope, candidate.scope)
    const direct = candidate.direct || !!stored?.direct
    const value = candidate.license || stored?.license || null
    let rating = assessLicense(value, scope)
    let source = candidate.license ? candidate.source : (stored?.source ?? candidate.source)
    let display = value
    if (stored?.license && candidate.license && stored.license.toUpperCase() !== candidate.license.toUpperCase()) {
      const previous = assessLicense(stored.license, scope)
      if (previous.severity === 'high' && rating.severity !== 'high') { display = stored.license; source = stored.source }
      rating = {
        severity: previous.severity === 'high' || stored.severity === 'high' || rating.severity === 'high' ? 'high' : 'review',
        reason: 'Conflicting declared and installed license data for this version. Verify the release artifact.',
      }
    } else if (stored?.reason.startsWith('Conflicting')) {
      rating = { severity: stored.severity === 'high' || rating.severity === 'high' ? 'high' : 'review', reason: stored.reason }
    }
    this.items.set(key, { ...candidate, license: display, source, scope, direct, ...rating })
  }
  report(): DependencyReport {
    const dependencies = Array.from(this.items.entries())
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, item]) => item)
    const summary = { high: 0, review: 0, unknown: 0, low: 0 }
    for (const dep of dependencies) summary[dep.severity]++
    if (summary.unknown) this.warn('Offline license evidence is incomplete. Check pinned artifacts and bundled notices before release.')
    return { dependencies, warnings: [...this.notes].sort(), summary, channels: licenseChannels.map(item => ({ ...item })) }
  }
}
