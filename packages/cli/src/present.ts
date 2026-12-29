import { relative, resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { type Homes, type SnapshotResult, looksSensitive, SnapshotConflict } from '../../core/src/index.js'
import { localPath, within } from '../../core/src/snapshot-io.js'
import type { migrate } from '../../core/src/migrate.js'
import type { audit } from '../../shield/src/audit.js'
import type { shield } from '../../shield/src/shield.js'
import { receiptText } from './receipt.js'
import { UsageError } from './options.js'

export type Write = (line: string) => void

/** All console labels and diagnostic strings may have originated in untrusted filenames. */
export function clean(input: string) {
  const text = stripVTControlCharacters(input).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '�')
  return looksSensitive(text) ? '[redacted]' : text
}
export function safeJson(data: unknown) {
  return JSON.stringify(data, (_key, value) => {
    if (typeof value !== 'string') return value
    return value.split('\n').map(clean).join('\n')
  })
}

export function failure(error: unknown) {
  if (error instanceof UsageError) return { code: 2, error: clean(error.message) }
  if (error instanceof SyntaxError) return { code: 1, error: 'Invalid input syntax. Check the JSON or configuration locally.' }
  const raw = error instanceof Error ? error.message : ''
  const opaque = !raw || /[\\/\r\n"'<>]|[a-z]:/i.test(raw) || looksSensitive(raw)
  let message = opaque ? 'Operation failed. Check file permissions, paths and client versions.' : clean(raw.slice(0, 350))
  if (/fetch failed|The operation was aborted/i.test(raw)) message = 'Report delivery failed. Retry the same batch.'
  return { code: error instanceof SnapshotConflict ? 3 : 1, error: message }
}

function labeler(h: Homes, out?: string) {
  const paths = { project: h.project, codex: h.codex, state: h.state, claude: h.claude,
    gemini: h.gemini, cursor: h.cursor, skills: h.agents, profile: h.home, ...(out ? { output: resolve(out) } : {}) }
  const roots = Object.entries(paths).map(([name, path]) => ({ name, path: localPath(path) }))
    .sort((a,b) => b.path.length - a.path.length)
  return (file: string) => {
    const root = roots.find(r => within(r.path, file))
    if (!root) return '[external file]'
    return clean(root.name + '/' + relative(root.path, file).replaceAll('\\', '/'))
  }
}

export function differences<T extends SnapshotResult>(homes: Homes, result: T, out?: string) {
  const label = labeler(homes, out)
  return { ...result, files: result.files.map(f => ({ ...f, path: label(f.path) })) }
}

export function printDiff(w: Write, result: SnapshotResult) {
  w((result.dryRun ? 'PREVIEW' : 'COMPLETE') + '    ' + result.changed + ' changes · ' + result.unchanged + ' unchanged')
  if (result.id) w('Snapshot   ' + result.id)
  for (const f of result.files) {
    w('  ' + f.operation.padEnd(7) + ' ' + clean(f.path) + '    ' + f.beforeBytes + ' → ' + f.afterBytes +
      ' B    ' + (f.beforeHash?.slice(0, 10) ?? '–') + ' → ' + (f.afterHash?.slice(0, 10) ?? '–'))
  }
}

function printWarnings(w: Write, warnings: string[]) {
  for (const warning of new Set(warnings)) w('  ! ' + clean(warning))
}
function numbers(w: Write, stats: Record<string, number>) {
  w('  ' + Object.entries(stats).filter(([,v]) => v).map(([k,v]) => k + ' ' + v).join(' · '))
}
export function printMigration(w: Write, report: Awaited<ReturnType<typeof migrate>>, ticket = true) {
  printDiff(w, report)
  numbers(w, report.stats)
  printWarnings(w, report.warnings)
  if (report.dryRun) {
    if (report.changed) w('Review the plan, then run with --apply. Session counts here are pending verification.')
    return
  }
  if (report.verifiedSessions.length) {
    w('Native readback passed. From the original project run codex resume or choose the exact session')
    for (const id of report.verifiedSessions) w('  codex resume ' + id)
  }
  if (report.stats.openCodeExports) w('Import the generated JSON from your project with OpenCode. Keep the recovery files private.')
  if (report.stats.archived) w('Open index.html in the archive folder. Review MEMORY.md and capsules before reuse.')
  if (report.id && ticket) {
    w(receiptText({ ...report.stats, coveredLines: 0 }))
    w('Export the card with byeclaude-kit receipt --id ' + report.id + ' --out ./receipt')
  }
}
export function printAudit(w: Write, report: ReturnType<typeof audit>) {
  w('OFFLINE    ' + report.inspected + ' files inspected · ' + report.findings.length + ' indicators')
  for (const f of report.findings) {
    w('  [' + f.evidence + '] ' + f.code + ' · ' + clean(f.location) + (f.line ? '#' + f.line : ''))
    w('    ' + clean(f.message))
  }
  w('Review local evidence. A configuration or installation alone cannot establish what was transmitted.')
}
export function printShield(w: Write, report: Awaited<ReturnType<typeof shield>>) {
  printDiff(w, report)
  w('License   MITNC-1.1 · ' + report.verifiedLines + ' covered lines · ' +
    (report.rights.contributors ?? 'unknown') + ' contributors')
  numbers(w, report.stats)
  w('Dependency licenses')
  numbers(w, report.dependencies.summary)
  for (const dep of report.dependencies.dependencies) {
    if (dep.severity !== 'low') w('  [' + dep.severity + '] ' + clean(dep.name) + ' · ' +
      (dep.license ? clean(dep.license) : 'unknown') + ' · ' + dep.reason)
  }
  for (const channel of report.dependencies.channels) w('  [' + channel.severity + '] ' + channel.name + ' · ' + channel.reason)
  printWarnings(w, [...report.rights.warnings, ...report.dependencies.warnings, ...report.warnings])
  for (const reason of report.blockers) w('  BLOCKED    ' + clean(reason))
  if (report.dryRun && report.changed) w('Review rights, scope and package constraints before --apply.')
}
