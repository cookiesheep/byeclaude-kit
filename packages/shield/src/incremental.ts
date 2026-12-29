import { posix } from 'node:path'
import { auditDependencyFiles, compareDependencies, isDependencyFile } from './dependencies.js'
import { relativeFile } from './dependencies-data.js'
import { inspectHeader, isSource } from './headers.js'
import { gitObjects, IncrementalError, type Tree } from './incremental-git.js'
import { verifyLicense } from './license.js'
import { manifestKind, rewriteManifest } from './manifest.js'
import { cargoWorkspaceLicense } from './manifest-toml.js'
import { excluded } from './walk.js'

export { IncrementalError }
export interface IncrementalOptions {
  root: string
  base: string
  head?: string
  /** Restricts source headers. Shared locks and dependency drift remain repository-wide. */
  scope?: string
  strict?: boolean
  mergeBase?: boolean
}
export interface IncrementalFinding {
  kind: 'header' | 'dependency' | 'coverage'
  severity: 'error' | 'warning' | 'notice'
  path: string
  message: string
}
export interface IncrementalReport {
  passed: boolean
  findings: IncrementalFinding[]
  checkedFiles: number
  missingHeaders: number
  dependencyChanges: number
  dependencyRisks: number
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const privateFolder = /(^|\/)(?:\.claude|\.codex|\.agents|\.cursor|\.gemini|\.ssh)(\/|$)/
const otherNotice = /^(?:licen[cs]e|copying)(?:[-.](?:mit|apache|gpl|bsd|agpl|lgpl|unlicense|mpl)[.\w-]*)?(?:\.(?:md|txt|rst|html))?$/i
const holder = (text: string) => verifyLicense(text)
  ? /^Copyright (?:\(c\)|©) \d{4}(?:[-–]\d{4})? (.+)$/m.exec(text)?.[1] : undefined
const safePath = (path: string) => relativeFile(path) && !/[\p{Cf}\u2028\u2029]/u.test(path)

function sourceScope(input: string) {
  const value = input.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '')
  if (input === '.' || input === './' || input === '.\\') return '.'
  if (!safePath(value) || excluded(value) || privateFolder.test(value)) {
    throw new IncrementalError('Scope must be a relative, owned source directory inside the repository.')
  }
  return value
}

function decode(bytes: Uint8Array) {
  try { return utf8.decode(bytes) } catch { return undefined }
}

function selectFiles(tree: Tree, match: (path: string) => boolean) {
  const result: Tree = new Map()
  for (const [path, blob] of tree) {
    if (blob.linked || privateFolder.test(path)) continue
    if (match(path)) result.set(path, blob)
  }
  return result
}

type Objects = ReturnType<typeof gitObjects>
const inside = (scope: string, path: string) => scope === '.' || path.startsWith(scope + '/')

function boundaries(git: Objects, tree: Tree, scope: string) {
  const declarations = selectFiles(tree, path => !excluded(path) && (
    (inside(scope, path) && (!!manifestKind(path) || otherNotice.test(posix.basename(path)))) ||
    (posix.basename(path) === 'Cargo.toml' && inside(posix.dirname(path), scope))
  ))
  const texts = new Map<string, string>()
  git.read(declarations, (path, data) => texts.set(path, data.length <= 8 * 1024 * 1024 ? decode(data) ?? '' : ''))
  const inherited = (dir: string) => {
    for (;; dir = posix.dirname(dir)) {
      const text = texts.get(posix.join(dir, 'Cargo.toml'))
      if (text !== undefined) {
        const license = text ? cargoWorkspaceLicense(text) : null
        if (license !== undefined) return license ?? undefined
      }
      if (dir === '.') return
    }
  }
  const principal = holder(texts.get(posix.join(scope, 'LICENSE')) ?? '')
  const foreign = new Map<string, string>()
  const blocked = new Set<string>()
  for (const [path, text] of texts) {
    if (!inside(scope, path)) continue
    const dir = posix.dirname(path)
    if (otherNotice.test(posix.basename(path))) {
      if (dir !== scope && (!principal || holder(text) !== principal)) foreign.set(dir, path)
      continue
    }
    const result = rewriteManifest(path, text, { protectLicenses: true, workspaceLicense: () => inherited(dir) })
    if (result.foreign && dir !== scope) foreign.set(dir, path)
    else if (!text || result.blocked) blocked.add(path)
  }
  return { foreign, blocked }
}

function checkHeaders(git: Objects, before: Tree, after: Tree, scope: string, findings: IncrementalFinding[]) {
  const owned = (path: string) => inside(scope, path)
  if (scope !== '.' && ![...after.keys(), ...before.keys()].some(owned)) {
    throw new IncrementalError('Scope has no tracked files in either commit. Check the directory spelling.')
  }
  if (before === after) return { checkedFiles: 0, missingHeaders: 0 }
  const old = boundaries(git, before, scope)
  const next = boundaries(git, after, scope)
  // A new foreign declaration cannot silently exempt files introduced in the same PR.
  for (const [dir, path] of next.foreign) {
    if (before.size && !old.foreign.has(dir)) findings.push({ kind: 'coverage', severity: 'error', path,
      message: 'New separate or unresolved license boundary. Verify ownership and the intended source scope.' })
  }
  for (const path of next.blocked) {
    if (!old.blocked.has(path) || before.get(path)?.id !== after.get(path)?.id) {
      findings.push({ kind: 'coverage', severity: 'warning', path,
        message: 'License declaration needs manual review. No source exemption inferred.' })
    }
  }
  const sources = selectFiles(after, path => {
    if (!owned(path) || before.get(path)?.linked === false || !isSource(path) || isDependencyFile(path)) return false
    for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) {
      if (next.foreign.has(dir)) return false
    }
    return true
  })
  let checkedFiles = 0, missingHeaders = 0
  git.read(sources, (path, data) => {
    const text = data.length <= 8 * 1024 * 1024 ? decode(data) : undefined
    if (text === undefined) {
      findings.push({ kind: 'coverage', severity: 'warning', path, message: 'Source exceeds 8 MiB or is not UTF-8.' })
      return
    }
    const { status } = inspectHeader(path, text)
    if (status === 'generated' || status === 'foreign' || status === 'unsupported') return
    checkedFiles++
    if (status === 'valid') return
    missingHeaders++
    findings.push({ kind: 'header', severity: 'error', path, message: status === 'conflict'
      ? 'Conflicting or misplaced MITNC-1.1 header. Review ownership and the two-line notice.'
      : 'Missing MITNC-1.1 SPDX and EU TDM header. Check ownership before applying Shield.' })
  })
  return { checkedFiles, missingHeaders }
}

function checkDependencies(git: Objects, before: Tree, after: Tree, findings: IncrementalFinding[]) {
  const previous = selectFiles(before, isDependencyFile)
  const current = selectFiles(after, isDependencyFile)
  if (previous.size === current.size && [...current].every(([path, blob]) => previous.get(path)?.id === blob.id)) {
    return { dependencyChanges: 0, dependencyRisks: 0 }
  }
  function audit(tree: Tree) {
    if (tree.size > 32768) throw new IncrementalError('Too many dependency metadata files to audit safely.')
    const files = new Map<string, string>()
    git.read(tree, (path, data) => {
      const text = decode(data)
      if (text === undefined || text.includes('\0')) throw new IncrementalError('Dependency metadata must use UTF-8.')
      if (tree === current && previous.get(path)?.id !== current.get(path)?.id && !text.trim() &&
        /(?:\.json|\.toml|\.lock|pnpm-lock\.yaml)$/.test(path)) {
        findings.push({ kind: 'coverage', severity: 'error', path, message: 'Dependency metadata is empty.' })
      }
      files.set(path, text)
    })
    return auditDependencyFiles(files)
  }
  const old = audit(previous)
  const next = audit(current)
  const delta = compareDependencies(old, next)
  for (const risk of delta.risks) {
    findings.push({ kind: 'dependency', path: risk.source, severity: risk.severity === 'high' ? 'error' : 'warning',
      message: risk.ecosystem + ' ' + risk.name + ' (' + risk.severity + ', ' + risk.scope + '). ' + risk.reason })
  }
  for (const message of next.warnings) {
    const invalid = 'Invalid JSON dependency metadata in '
    if (message.startsWith(invalid)) {
      const path = message.slice(invalid.length)
      if (previous.get(path)?.id !== current.get(path)?.id) {
        findings.push({ kind: 'coverage', severity: 'error', path, message: 'Invalid JSON dependency metadata.' })
      }
      continue
    }
    if (message.startsWith('Offline license evidence') || old.warnings.includes(message)) continue
    findings.push({ kind: 'coverage', path: '.', severity: 'warning', message })
  }
  return {
    dependencyChanges: delta.added.length + delta.removed.length + delta.changed.length,
    dependencyRisks: delta.risks.length,
  }
}

/** Read committed snapshots only. A zero base is GitHub's first-push sentinel. */
export function incrementalCheck(options: IncrementalOptions): IncrementalReport {
  const scope = sourceScope(options.scope ?? '.')
  const git = gitObjects(options.root)
  const head = git.commit(options.head ?? 'HEAD')
  const after = git.tree(head)
  let before: Tree = new Map()
  if (!/^(?:0{40}|0{64})$/.test(options.base)) {
    const base = git.commit(options.base)
    const revision = options.mergeBase ? git.commonAncestor(base, head) : base
    before = revision === head ? after : git.tree(revision)
  }
  const findings: IncrementalFinding[] = []
  for (const tree of before === after ? [after] : [before, after]) {
    for (const [path, blob] of tree) {
      if (privateFolder.test(path)) continue
      if (!safePath(path)) throw new IncrementalError('Rename unsupported or sensitive Git paths before auditing.')
      if (tree === after && blob.linked && before.get(path)?.linked !== true &&
        (isDependencyFile(path) || manifestKind(path) || otherNotice.test(posix.basename(path)))) {
        findings.push({ kind: 'coverage', severity: 'error', path,
          message: 'Linked license or dependency metadata cannot establish an exemption.' })
      }
    }
  }
  const headers = checkHeaders(git, before, after, scope, findings)
  const dependencies = checkDependencies(git, before, after, findings)
  const passed = !findings.some(f => f.severity === 'error' || (options.strict && f.severity === 'warning'))
  return { passed, findings, ...headers, ...dependencies }
}
