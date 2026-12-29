import { isRepositoryName, scopeHint } from './github-evidence.js'
import { execFileSync } from 'node:child_process'
import { trustedGit } from '../../core/src/trusted-bin.js'
import { lstatSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { applyChanges, previewChanges, type FileChange } from '../../core/src/snapshot.js'
import { assertVersion, localPath, within, directories, digest } from '../../core/src/snapshot-io.js'
import type { Homes } from '../../core/src/paths.js'
import { migrationRoots } from '../../core/src/migrate.js'
import { looksSensitive } from '../../core/src/sensitive.js'
import { auditDependencies } from './dependencies.js'
import { planEdge } from './edge.js'
import { inspectHeader, isSource } from './headers.js'
import { licenseText, verifyLicense } from './license.js'
import { manifestKind, rewriteManifest } from './manifest.js'
import { cargoWorkspaceLicense } from './manifest-toml.js'
import { rightsCheck } from './rights.js'
import { excluded, readText, slashPath, tree } from './walk.js'

export interface ShieldOptions {
  homes: Homes
  scope?: string
  holder?: string
  year?: number
  confirmRights?: boolean
  contributorsAuthorized?: boolean
  site?: string
  blockSearch?: boolean
  blockUser?: boolean
  badge?: { base: string, repo: string }
  dryRun?: boolean
  check?: boolean
}
const copyright = /^Copyright[ \t]+(?:\(c\)|©)[ \t]+\d{4}(?:[-–]\d{4})?[ \t]+(.+?)[ \t]*$/im
const otherNotice = /^(?:licen[cs]e|copying)(?:[-.](?:mit|apache|gpl|bsd|agpl|lgpl|unlicense|mpl)[.\w-]*)?(?:\.(?:md|txt|rst|html))?$/i

// Match the entire whitespace-normalized grant. A familiar MIT opening may hide additional terms.
function canRelicense(text: string, holder: string) {
  const start = text.indexOf('Permission is hereby')
  if (start < 0 || copyright.exec(text)?.[1] !== holder) return false
  const header = text.slice(0, start).replace(copyright, '').trim().replace(/\s+/g, ' ')
  const hash = digest(text.slice(start).replace(/\s+/g, ' ').trim())
  if (hash === 'fe2a9817987f862eaced948f0468c7f51d2fedfc48c5c505b246a49a3870e9a5') {
    return !header || /^(?:The )?MIT License(?: \(MIT\))?$/i.test(header)
  }
  // Published MITNC-1.0 text at the-shop/mitnc v1.1, versions/MITNC-1.0/LICENSE.
  return hash === 'dd4b4edc9a65ed5d7f3c83d0f1950f84ace05954d3a2092a6717b8af0935af7a'
    && header === 'MIT + NO CLAUDE License (MITNC-1.0) SPDX-License-Identifier: LicenseRef-MITNC-1.0'
}

function knownFiles(scope: string) {
  try {
    const out = execFileSync(trustedGit(scope), ['-c', 'core.fsmonitor=false', '--literal-pathspecs', '-C', scope,
      'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'], {
      encoding: 'utf8', timeout: 30000, stdio: 'pipe', maxBuffer: 32 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' },
    })
    return new Set(out.split('\0'))
  } catch { return undefined }
}

function inheritedLicense(project: string, manifest: string, source: string, inspect: typeof readText) {
  for (let dir = dirname(manifest); within(project, dir); dir = dirname(dir)) {
    const path = join(dir, 'Cargo.toml')
    const text = path === manifest ? source : inspect(path)?.text
    if (text !== undefined) {
      const license = cargoWorkspaceLicense(text)
      if (license !== undefined) return license ?? undefined
    } else if (lstatSync(path, { throwIfNoEntry: false })) break
    if (dir === dirname(dir)) break
  }
  return undefined
}

// The dry-run flag alone can change between displaying a preview and applying it.
function intent(opts: ShieldOptions) {
  return digest(JSON.stringify([opts.homes.project, opts.homes.state, opts.scope, opts.holder, opts.year,
    !!opts.confirmRights, !!opts.contributorsAuthorized, !!opts.check, opts.site, !!opts.blockSearch, !!opts.blockUser,
    opts.badge?.base, opts.badge?.repo]))
}

function badgeChange(root: string, scope: string, config: NonNullable<ShieldOptions['badge']>): FileChange | undefined {
  const url = new URL(config.base)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw Error('Badge destination requires a clean HTTPS origin')
  }
  if (!isRepositoryName(config.repo)) {
    throw Error('Badge requires owner/repository')
  }
  const path = join(root, 'README.md')
  const current = readText(path)
  if (!current) throw Error('Cannot add a badge without a readable README.md')
  const mark = '[![MITNC verification](' + url.origin + '/v1/badge/' + config.repo + '.svg)](' + url.origin + '/repo/' + config.repo + ')'
  const nl = current.text.includes('\r\n') ? '\r\n' : '\n'
  const hint = scope ? scopeHint(scope) : ''
  if (current.text.includes(mark)) {
    if (!hint || current.text.includes(hint)) return
    if (current.text.includes('<!-- byeclaude-kit-license:')) throw Error('Review the existing README license path before changing scope.')
    return { path, data: current.text.replace(mark, mark + nl + hint), kind: 'badge', beforeHash: current.hash }
  }
  const title = /^# [^\n]+(?:\n|$)/m.exec(current.text)
  const pos = title ? title.index + title[0].length : current.text.length
  return { path, data: current.text.slice(0, pos) + nl + mark + nl + (hint ? hint + nl : '') + current.text.slice(pos),
    kind: 'badge', beforeHash: current.hash }
}

export function planShield(opts: ShieldOptions) {
  const project = localPath(opts.homes.project)
  const root = resolve(project, opts.scope ?? '.')
  const rootName = slashPath(relative(project, root))
  if (!within(project, root) || excluded(rootName) || !directories(root)) throw Error('Choose an owned directory inside the project')
  const rights = rightsCheck(project, root)
  const dependencies = auditDependencies(root)
  const warnings: string[] = [...rights.warnings, ...dependencies.warnings]
  const blockers: string[] = []
  const changes: FileChange[] = []
  const issues: Array<{ path: string, problem: string }> = []
  const stats = { scanned: 0, covered: 0, coveredLines: 0, added: 0, addedLines: 0, excluded: 0, manifests: 0 }
  const evidence = new Map<string, string>()
  function inspect(path: string) {
    const file = readText(path)
    if (file) {
      if (evidence.has(path) && evidence.get(path) !== file.hash) throw Error('Licensing evidence changed during preview')
      evidence.set(path, file.hash)
    }
    return file
  }
  const original = inspect(join(root, 'LICENSE'))?.text ?? ''
  const existing = verifyLicense(original)
  const priorNotice = copyright.exec(original)
  const currentHolder = priorNotice?.[1]
  const holder = opts.holder?.trim() || currentHolder
  if (holder && looksSensitive(holder)) throw Error('Invalid rights holder')
  const notice = priorNotice && holder === currentHolder ? priorNotice[0].trimEnd()
    : 'Copyright (c) ' + (opts.year ?? new Date().getUTCFullYear()) + ' ' + (holder || 'Rights holder pending')
  if (priorNotice && opts.year !== undefined) warnings.push('Preserved the existing copyright notice. --year applies only to new notices.')
  const template = existing ? original : licenseText(notice)
  const listing = tree(root, { omit: rel => /(^|\/)(?:\.claude|\.codex|\.agents|\.cursor|\.gemini|\.ssh)(\/|$)/.test(rel)
    || (!!rel && !!lstatSync(join(root, rel), { throwIfNoEntry: false })?.isDirectory()
      && !!lstatSync(join(root, rel, '.git'), { throwIfNoEntry: false })) })
  const tracked = knownFiles(root)
  if (!tracked && rights.gitHistory) blockers.push('Git could not enumerate eligible files')
  const files = listing.paths.filter(path => !tracked || tracked.has(slashPath(relative(root, path))))
  const omitted = new Set<string>()
  stats.excluded += listing.skipped + listing.paths.length - files.length
  const skip = (file: string) => {
    for (const dir of omitted) if (within(dir, file)) return true
    return false
  }
  const relativeName = (file: string) => slashPath(relative(project, file))
  for (const path of listing.paths) {
    if (!otherNotice.test(basename(path))) continue
    const dir = dirname(path)
    const data = inspect(path)
    const own = data && verifyLicense(data.text)
    if (dir !== root && (!own || copyright.exec(data.text)?.[1] !== holder)) {
      omitted.add(dir)
      warnings.push('A separately licensed subtree was left unchanged: ' + relativeName(dir))
    } else if (dir === root && basename(path) !== 'LICENSE') {
      blockers.push('Review the additional license file before changing scope: ' + relativeName(path))
    }
  }
  // Classify complete package boundaries before planning *any* source edit. A source
  // can precede its manifest in directory order, and an ancestor can cover several packages.
  const manifests = new Map<string, { file: NonNullable<ReturnType<typeof readText>>, result: ReturnType<typeof rewriteManifest> }>()
  for (const path of files) {
    if (!manifestKind(path) || skip(path)) continue
    const file = inspect(path)
    if (!file) continue
    const result = rewriteManifest(path, file.text, {
      protectLicenses: true, workspaceLicense: () => inheritedLicense(project, path, file.text, inspect),
    })
    const dir = dirname(path)
    if (result.foreign && dir !== root) {
      omitted.add(dir)
      warnings.push('A separately licensed or unresolved package was left unchanged: ' + relativeName(path))
    } else manifests.set(path, { file, result })
  }
  if (dependencies.summary.high) warnings.push('Review high-risk license combinations before distribution.')
  if (rootName) warnings.push('Mixed scope. Keep the original licenses outside ' + rootName + ' and publish the boundary with the package.')
  const units = new Set([root])
  for (const path of files) {
    if (skip(path)) { stats.excluded++; continue }
    const rel = relativeName(path)
    const manifest = manifestKind(path)
    if (!manifest && !isSource(rel)) continue
    const checked = manifests.get(path)
    const file = manifest ? checked?.file : readText(path)
    if (!file) {
      stats.excluded++
      if (manifest) blockers.push('Unreadable or linked manifest: ' + rel)
      else warnings.push('Skipped a linked, oversized or non-text source: ' + rel)
      continue
    }
    if (checked) {
      const { result } = checked
      for (const warning of result.warnings) warnings.push(rel + ' · ' + warning)
      if (result.blocked) { blockers.push('Review incompatible manifest: ' + rel); continue }
      if (result.warnings.some(w => w.startsWith('Virtual Cargo workspace') || w.startsWith('No [project] table'))) continue
      if (manifest !== 'docker') units.add(dirname(path))
      stats.manifests++
      if (result.text !== file.text) {
        changes.push({ path, data: result.text, beforeHash: file.hash, kind: 'manifest' })
        issues.push({ path: rel, problem: 'license field' })
      }
      continue
    }
    const header = inspectHeader(rel, file.text)
    if (header.status === 'conflict') {
      blockers.push('Conflicting or misplaced license header: ' + rel)
      continue
    }
    if (header.status === 'valid' || header.status === 'missing') {
      stats.scanned++
      if (header.status === 'valid') {
        stats.covered++
        stats.coveredLines += header.lines
      } else {
        stats.added++
        stats.addedLines += header.lines
        changes.push({ path, data: header.text, beforeHash: file.hash, kind: 'source-header' })
        issues.push({ path: rel, problem: 'missing header' })
      }
    } else {
      stats.excluded++
      if (header.status === 'foreign') warnings.push('Preserved copyright or third-party notice: ' + rel)
    }
  }
  for (const unit of units) {
    const path = join(unit, 'LICENSE')
    const prior = inspect(path)
    if (prior && verifyLicense(prior.text)) {
      if (holder && copyright.exec(prior.text)?.[1] !== holder) blockers.push('Existing license belongs to a different holder: ' + relativeName(path))
      continue
    }
    if (prior) {
      if (!holder || !canRelicense(prior.text, holder)) {
        blockers.push('Verify the existing license and copyright manually: ' + relativeName(path))
        continue
      }
    } else if (lstatSync(path, { throwIfNoEntry: false })) {
      blockers.push('Unsafe LICENSE target: ' + relativeName(path))
      continue
    }
    changes.push({ path, beforeHash: prior?.hash ?? null, data: template, kind: 'license' })
    issues.push({ path: relativeName(path), problem: 'missing MITNC-1.1 license' })
  }
  if (changes.length && !opts.check) {
    if (!holder) blockers.push('Supply an authorized --holder')
    if (!opts.confirmRights) blockers.push('Review ownership and pass --confirm-rights before relicensing')
    if (((rights.contributors ?? 0) > 1 || rights.shallow) && !opts.contributorsAuthorized) {
      blockers.push('Obtain written rights from all relevant contributors or select an independently owned --scope')
    }
  }
  if (opts.badge) {
    const edit = badgeChange(project, rootName, opts.badge)
    if (edit) changes.push(edit)
  }
  if (opts.site) {
    const site = resolve(project, opts.site)
    if (!directories(localPath(site))) throw Error('Site root must already exist')
    const edge = planEdge(site, { blockSearch: opts.blockSearch, blockUser: opts.blockUser })
    changes.push(...edge.changes)
    warnings.push(...edge.warnings)
  }
  // Modified files already carry their own beforeHash in the transaction.
  for (const change of changes) evidence.delete(change.path)
  return { changes, issues, blockers, warnings: [...new Set(warnings)], dependencies, rights, stats,
    previewIntent: intent(opts), evidence: [...evidence],
    roots: migrationRoots(opts.homes, opts.site ? resolve(project, opts.site) : undefined) }
}

export async function shield(opts: ShieldOptions, plan = planShield(opts)) {
  const { changes, roots, previewIntent, evidence, ...report } = plan
  if (previewIntent !== intent(opts)) throw Error('Shield options changed. Review a new preview before applying.')
  const options = { stateDir: opts.homes.state, roots, metadata: { kind: 'shield', stats: report.stats } }
  const preview = opts.check || opts.dryRun !== false || report.blockers.length > 0
  if (!preview) for (const [path, hash] of evidence) assertVersion(path, hash)
  const result = preview ? previewChanges(changes, options) : await applyChanges(changes, options)
  return { ...report, ...result, verifiedLines: report.stats.coveredLines + (preview ? 0 : report.stats.addedLines),
    compliant: !report.blockers.length && (!preview || !report.issues.length) }
}
