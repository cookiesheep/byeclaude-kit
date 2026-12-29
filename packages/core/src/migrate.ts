import { dirname, join, resolve, isAbsolute } from 'node:path'
import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import {
  digest, getTitle, parseRecords, planArchive, recoverOriginal, recoveryRecord, toNativeClaude, toNativeRollout,
  toOpenCode,
} from '../../bridge/src/index.js'
import { codexVersion, resolveCodexBinary, verifyNativeCopies } from './codex-client.js'
import { registerThreads, undoThreads, type ThreadRecord } from './codex-index.js'
import { discoverSessions, mapPath, projectSlug, recordedDirectory, type Homes, type Target } from './paths.js'
import { applyChanges, listSnapshots, planFile, revertSnapshot, type FileChange, type SnapshotContext } from './snapshot.js'
import { localPath, readRegular, scope } from './snapshot-io.js'
import { planAssets } from './assets.js'
import { planMcp } from './mcp.js'

export type Destination = Target | 'claude' | 'opencode'
export interface MigrationOptions {
  homes: Homes
  targets?: readonly Destination[]
  /** Explicit JSONL transcript(s). Never enumerate a different account by default. */
  sessions?: readonly string[]
  archives?: readonly string[]
  output?: string
  allProjects?: boolean
  allHistory?: boolean
  assets?: boolean
  history?: boolean
  cli?: string
  provider?: string
  openCodeFormat?: 'v1' | 'v2'
  dryRun?: boolean
  /** For moving a session between machines with different project locations. */
  relocate?: boolean
}

export function migrationRoots(h: Homes, output?: string) {
  return [...new Set([h.home, h.project, h.claude, h.codex, h.state, h.gemini, h.cursor,
    h.agents, ...(output ? [resolve(output)] : [])])]
}

function localTitle(homes: Homes, meta: unknown) {
  if (!meta || typeof meta !== 'object' || !('id' in meta) || typeof meta.id !== 'string') return
  const names = readRegular(localPath(join(homes.codex, 'session_index.jsonl')))
  if (!names) return
  const last = parseRecords(names.data.toString('utf8')).rows.findLast(row =>
    row.id === meta.id && typeof row.thread_name === 'string' && !!row.thread_name.trim())
  return last ? String(last.thread_name) : undefined
}

// Deterministic, private to this destination. Never used in the receipt or for analytics.
function sessionId(source: string, directory: string, target: string) {
  const h = digest(JSON.stringify([source, directory, target]))
  return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-')
}

function intent({ dryRun: _dryRun, ...rest }: MigrationOptions) {
  return digest(JSON.stringify(rest))
}

export function prepareMigration(opts: MigrationOptions) {
  const h = opts.homes
  const roots = migrationRoots(h, opts.output)
  const allowed = scope(roots)
  const output = opts.output ? resolve(opts.output) : join(h.state, 'exports')
  const destinations = new Set(opts.targets ?? ['codex'])
  const targets = Array.from(destinations).filter((t): t is Target => ['codex', 'gemini', 'cursor'].includes(t))
  const changes: FileChange[] = []
  const warnings: string[] = []
  const records: ThreadRecord[] = []
  const stats = {
    sessions: 0, claudeExports: 0, openCodeExports: 0, duplicates: 0, skipped: 0, archived: 0, capsules: 0,
    skills: 0, commands: 0, rules: 0, memoryChars: 0, mcp: 0, blocked: 0, tools: 0,
  }
  if (opts.assets !== false && targets.length) {
    const assets = planAssets(h, targets)
    const mcp = planMcp(h, targets)
    for (const plan of [assets, mcp]) {
      changes.push(...plan.changes)
      warnings.push(...plan.warnings)
      Object.assign(stats, plan.stats)
    }
    if (mcp.stats.mcp) warnings.push('MCP configurations are untested. Review the servers and permissions before enabling them.')
  }
  const destinationsWithHistory = ['codex', 'opencode', 'claude'].some(k => destinations.has(k as Destination))
  const files = opts.history === false || !destinationsWithHistory ? [] :
    opts.sessions ?? (destinations.has('claude') ? [] : discoverSessions(h, opts.allProjects))
  if (destinations.has('claude') && !opts.sessions?.length && opts.history !== false) {
    throw Error('Select a Codex rollout with --source for reverse migration')
  }
  let executable = ''
  let version = ''
  const seen = new Set<string>()
  const addProjection = (source: Buffer, id: string, path: string, body: string, kind: string) => {
    const safe = allowed.projectPath(path)
    const backup = allowed.projectPath(join(h.state, 'recovery', id + '.json'))
    if (seen.has(id)) { stats.duplicates++; return false }
    seen.add(id)
    const archived = readRegular(backup)
    const before = readRegular(safe)
    if (archived && before) {
      const header = JSON.parse(archived.data.toString('utf8'))
      if (header?.sourceDigest !== digest(source)) throw Error('Another source uses this session ID')
      if (header?.projectionDigest !== before.hash) warnings.push('Previously migrated session changed. Left intact.')
      stats.duplicates++
      return false
    }
    if (before || archived) throw Error('Session destination already exists or recovery record is incomplete')
    changes.push({ path: safe, data: body, kind, beforeHash: null, mode: 0o600 },
      { path: backup, data: recoveryRecord(source, body), kind: 'recovery', beforeHash: null, mode: 0o600 })
    return true
  }
  for (const sourcePath of files) {
    const path = localPath(resolve(sourcePath))
    const bytes = readRegular(path)?.data
    if (!bytes) throw Error('Missing transcript')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const history = parseRecords(text)
    const meta = history.rows.find(row => row.type === 'session_meta')?.payload
    const isCodex = !!meta && typeof meta === 'object'
    const recorded = recordedDirectory(text) ||
      (isCodex && 'cwd' in meta && typeof meta.cwd === 'string' ? meta.cwd : undefined)
    if (!recorded && opts.allProjects && !opts.sessions?.length) {
      stats.skipped++
      warnings.push('Unknown original directory. Use --source and --relocate for a specific project.')
      continue
    }
    const original = mapPath(recorded || h.project)
    const cwd = opts.relocate ? h.project : original
    if (!isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      if (opts.sessions?.length) throw Error('Original project unavailable. Select a project and pass --relocate.')
      stats.skipped++
      warnings.push('Missing project directory. Select the file and use --relocate to move it.')
      continue
    }
    const sourceHash = digest(bytes)
    const fallbackTime = statSync(path).mtime.toISOString()
    const base = { cwd, fallbackTime, allHistory: opts.allHistory }
    if (history.invalid) warnings.push('Damaged records omitted from native history. Raw bytes retained locally.')
    if (destinations.has('codex')) {
      if (!executable) {
        executable = resolveCodexBinary(opts.cli, h.project)
        version = codexVersion(executable)
      }
      const session = sessionId(sourceHash, cwd, 'codex:' + !!opts.allHistory)
      let projection
      try {
        projection = toNativeRollout(text, { ...base, cliVersion: version, sessionId: session, provider: opts.provider })
      } catch (err) {
        if (opts.sessions?.length || !(err instanceof Error) || !err.message.includes('No resumable')) throw err
        stats.skipped++
        warnings.push('Skipped a transcript with no resumable user input.')
        continue
      }
      const dest = allowed.projectPath(join(h.codex, projection.relativePath))
      if (addProjection(bytes, session, dest, projection.body, 'codex-session')) {
        stats.sessions++
        stats.tools += projection.tools
        if (projection.stats.inferredTimestamps) warnings.push('Some timestamps were inferred from neighboring records or source mtime.')
        records.push({ id: session, path: dest, relativePath: projection.relativePath, cwd, hash: digest(projection.body),
          expected: projection.turns, cliVersion: version, title: projection.title, created: projection.created,
          updated: projection.updated, firstUserText: projection.firstUserText, provider: opts.provider || 'openai' })
      }
    }
    if (destinations.has('claude')) {
      if (!isCodex && !history.rows.some(row => row.type === 'response_item')) throw Error('Expected a Codex rollout')
      const session = sessionId(sourceHash, cwd, 'claude')
      const named = history.rows.findLast(row => {
        const p = row.payload
        return p && typeof p === 'object' && 'type' in p && p.type === 'thread_name_updated'
      })?.payload
      const title = named && typeof named === 'object' && 'thread_name' in named && typeof named.thread_name === 'string'
        ? named.thread_name : localTitle(h, meta) ?? getTitle(history.rows)
      const result = toNativeClaude(text, { ...base, sessionId: session, title })
      const folder = cwd === h.project ? h.projectSlug : projectSlug(cwd)
      if (folder.length > 200 && folder !== h.projectSlug) throw Error('Select the Claude project directory for this long path.')
      if (folder.length > 255) throw Error('Set CLAUDE_CODE_PROJECT_DIR_NAME to the existing Claude project folder.')
      if (addProjection(bytes, session, join(h.claude, 'projects', folder, session + '.jsonl'), result.body, 'claude-session')) {
        stats.claudeExports++
        if (result.stats.unrepresented.length) warnings.push('Unsupported provider-specific items retained in local recovery.')
      }
    }
    if (destinations.has('opencode')) {
      const data = toOpenCode(text, { ...base, format: opts.openCodeFormat })
      const id = data.info.id
      const folder = opts.output ? output : join(output, 'opencode')
      if (addProjection(bytes, id, join(folder, id + '.json'), JSON.stringify(data) + '\n', 'opencode-export')) stats.openCodeExports++
    }
  }
  if (opts.archives?.length) {
    const archive = planArchive(opts.archives)
    const dir = opts.output ? output : join(output, 'archive')
    for (const [path, data] of archive.files) {
      const item = planFile(join(dir, path), data, 'archive', 0o600, roots)
      if (item.beforeHash !== null && item.beforeHash !== digest(data)) {
        throw Error('Archive file differs. Choose an empty --out directory or revert the earlier export.')
      }
      changes.push(item)
      if (item.beforeHash === null) {
        if (path.startsWith('conversations/')) stats.archived++
        if (path.startsWith('capsules/')) stats.capsules++
        stats.memoryChars += archive.memoryCharsByFile.get(path) ?? 0
      }
    }
    warnings.push(...archive.warnings)
  }
  return { changes, warnings: [...new Set(warnings)], stats, records, executable, roots, intent: intent(opts) }
}

export async function migrate(opts: MigrationOptions, plan = prepareMigration(opts)) {
  if (plan.intent !== intent(opts)) throw Error('Migration options changed. Review a new preview before applying.')
  const { changes, warnings, stats, records, executable, roots } = plan
  const homes = opts.homes
  const dryRun = opts.dryRun ?? true
  const snapshot = await applyChanges(changes, {
    roots, stateDir: homes.state, dryRun,
    metadata: { kind: 'migration', reportBatchId: randomUUID(), stats, ...(records.length ? { codex: homes.codex, sqlite: homes.sqlite } : {}) },
    ...(records.length ? {
      afterWrite: async (ctx: SnapshotContext) => verifyNativeCopies(executable, records, blank =>
        registerThreads(records, homes, blank, ctx)),
      rollback: (ctx: SnapshotContext) => undoThreads(homes, ctx, true),
    } : {}),
  })
  return { ...snapshot, warnings, stats, verifiedSessions: dryRun ? [] : records.map(r => r.id) }
}

export async function revert(homes: Homes, options: { id?: string, dryRun?: boolean, output?: string } = {}) {
  const pending = listSnapshots(homes.state).filter(s => ['pending', 'committed', 'reverting'].includes(s.status))
  const snapshot = options.id ? pending.find(s => s.id === options.id) : pending[0]
  if (!snapshot) throw Error('No matching active snapshot')
  const validate = (ctx: SnapshotContext, apply: boolean) => {
    const data = ctx.metadata
    if (!data || typeof data !== 'object' || !('codexIndex' in data)) return
    if (!('codex' in data) || !('sqlite' in data) || data.codex !== homes.codex || data.sqlite !== homes.sqlite) {
      throw Error('Use the same Codex home and SQLite directory as the migration')
    }
    return undoThreads(homes, ctx, apply)
  }
  return revertSnapshot(snapshot.id, { stateDir: homes.state, roots: migrationRoots(homes, options.output),
    dryRun: options.dryRun ?? true, validateRevert: ctx => validate(ctx, false), beforeRevert: ctx => validate(ctx, true) })
}

export async function recoverSession(homes: Homes, projection: string, recordID: string, output: string, dryRun = true) {
  if (!/^(?:ses_[a-z0-9]{26}|[0-9a-f-]{36})$/i.test(recordID)) throw Error('Invalid recovery ID')
  const record = readRegular(localPath(join(homes.state, 'recovery', recordID + '.json')))
  const current = readRegular(localPath(resolve(projection)))
  if (!record || !current) throw Error('Missing recovery record or projected session')
  const data = recoverOriginal(record.data.toString('utf8'), current.data.toString('utf8'))
  return applyChanges([{ path: resolve(output), data, kind: 'recovered', mode: 0o600, beforeHash: null }], {
    roots: migrationRoots(homes, dirname(resolve(output))), stateDir: homes.state, dryRun, metadata: { kind: 'recovery' },
  })
}
