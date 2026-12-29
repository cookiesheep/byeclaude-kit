import { resolve } from 'node:path'
import {
  applyChanges, listSnapshots, migrate, migrationRoots, recoverSession, revert, VERSION,
} from '../../core/src/index.js'
import { audit, checkArtifact, planEdge, shield } from '../../shield/src/index.js'
import { incrementalCheck } from '../../shield/src/incremental.js'
import { isObj } from '../../bridge/src/normalize.js'
import { helpText, migration, parseOptions, profile, protection, UsageError } from './options.js'
import { clean, differences, failure, printAudit, printDiff, printMigration, printShield, safeJson, type Write } from './present.js'
import { makeTicket } from './ticket.js'
import { wizard } from './wizard.js'

interface IO {
  write: Write
  error: Write
  input: NodeJS.ReadableStream
  tty: boolean
}
export async function runCli(argv: string[], io: IO): Promise<number> {
  const w = io.write
  try {
    const { command, v, help } = parseOptions(argv, io.tty)
    const show = (data: unknown, text: () => void) => v.json ? w(safeJson(data)) : text()
    if (v.version) { show({ version: VERSION }, () => w(VERSION)); return 0 }
    if (help) { show({ help: helpText }, () => w(helpText)); return 0 }
    const h = profile(v)
    switch (command) {
      case 'wizard': return await wizard(h, w, io.input, v.home ? {} : process.env)
      case 'audit': {
        const data = audit({ homes: h, env: v.home ? {} : process.env })
        show(data, () => printAudit(w, data))
        return 0
      }
      case 'migrate': {
        const result = differences(h, await migrate(migration(h, v)), v.out)
        show(result, () => printMigration(w, result))
        return 0
      }
      case 'revert': {
        if (v.list) {
          if (v.apply || v.id || v.out) throw new UsageError('Use revert --list separately.')
          const snapshots = listSnapshots(h.state).map(({ status, createdAt, id, metadata, files }) => ({
            id, status, createdAt, files: files.length, kind: isObj(metadata) &&
              ['shield','migration','recovery','edge'].includes(String(metadata.kind)) ? String(metadata.kind) : 'files',
          }))
          show({ snapshots }, () => {
            if (!snapshots.length) w('No snapshots.')
            for (const s of snapshots) w([s.id, s.createdAt, s.kind, s.status, s.files + ' files'].join('    '))
          })
          return 0
        }
        const result = differences(h, await revert(h, { id: v.id, dryRun: !v.apply, output: v.out }), v.out)
        show(result, () => printDiff(w, result))
        return 0
      }
      case 'recover': {
        if (!v.id || !v.out || v.source?.length !== 1) throw new UsageError('Use --id SESSION, one --source and --out NEW_FILE.')
        const result = differences(h, await recoverSession(h, v.source[0]!, v.id, v.out, !v.apply), v.out)
        show(result, () => printDiff(w, result))
        return 0
      }
      case 'check': {
        if (!v.base) throw new UsageError('Use check --base SHA or shield --check for the working tree.')
        const report = incrementalCheck({ root: h.project, base: v.base, head: v.head, scope: v.scope,
          strict: v.strict, mergeBase: v['merge-base'] })
        show(report, () => {
          w('INCREMENTAL    ' + report.checkedFiles + ' sources · ' + report.missingHeaders +
            ' missing headers · ' + report.dependencyChanges + ' dependency changes · ' + report.dependencyRisks + ' risks')
          for (const f of report.findings) w('  [' + f.severity + '] ' + clean(f.path) + ' · ' + clean(f.message))
        })
        return report.passed ? 0 : 1
      }
      case 'shield': {
        const opts = protection(h, v)
        if (v.artifact) {
          const report = checkArtifact(resolve(v.artifact), v.headers)
          show(report, () => {
            w('ARTIFACT    ' + (report.valid ? 'Passed' : 'Review required'))
            for (const error of report.errors) w('  ! ' + clean(error))
          })
          return report.valid ? 0 : 1
        }
        const site = v.site ? resolve(h.project, v.site) : undefined
        if (v['edge-only'] && site) {
          const { changes, warnings } = planEdge(site, opts)
          const snapshot = await applyChanges(changes, { roots: migrationRoots(h, site),
            stateDir: h.state, dryRun: !v.apply, metadata: { kind: 'edge' } })
          const report = { ...differences(h, snapshot, site), warnings }
          show(report, () => {
            printDiff(w, report)
            for (const warning of warnings) w('  ! ' + clean(warning))
          })
          return v.check && report.changed ? 1 : 0
        }
        const report = differences(h, await shield(opts), site)
        show(report, () => printShield(w, report))
        return (v.apply && report.blockers.length) || (v.check && !report.compliant) ? 1 : 0
      }
      case 'receipt': {
        const receipt = await makeTicket(h, v)
        show(receipt, () => {
          if ('duplicate' in receipt) {
            w(receipt.duplicate ? 'Report already counted. HTTP 200' : 'Report accepted. HTTP 201')
          }
          else if ('body' in receipt) {
            w(receipt.notice)
            w('POST ' + receipt.endpoint)
            w(JSON.stringify(receipt.body))
            w('To send, replace --preview-report with --confirm-report ' + receipt.confirm)
          } else if (receipt.text) {
            w(receipt.text)
            if (receipt.files?.length) w('Saved locally    ' + receipt.files.join(' · '))
            if (receipt.copied) w('Copied to clipboard    ' + receipt.copied)
            for (const [platform, message] of Object.entries(receipt.copy!)) w('\n[' + platform + ']\n' + message)
          }
        })
        return 0
      }
    }
  } catch (err) {
    const data = failure(err)
    if (argv.includes('--json')) w(safeJson(data))
    else io.error('byeclaude-kit    ' + data.error)
    return data.code
  }
}
