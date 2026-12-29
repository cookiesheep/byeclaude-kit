import { parseArgs } from 'node:util'
import { resolveHomes, type Destination, type Homes, type MigrationOptions, VERSION } from '../../core/src/index.js'
import type { ShieldOptions } from '../../shield/src/shield.js'

export class UsageError extends Error {}
const flag = { type: 'boolean' } as const
const value = { type: 'string' } as const
const common = {
  help: { ...flag, short: 'h' }, version: { ...flag, short: 'v' }, json: flag, interactive: flag,
  project: value, home: value, 'claude-home': value, 'codex-home': value, 'sqlite-home': value,
  'state-dir': value, 'gemini-home': value, 'cursor-home': value, 'project-slug': value,
} as const
const write = { 'dry-run': flag, apply: flag }
const move = {
  ...write, source: { ...value, multiple: true }, archive: { ...value, multiple: true },
  out: value, to: value, 'opencode-format': value, 'codex-bin': value, provider: value,
  'include-assets': flag, 'assets-only': flag, 'sessions-only': flag, 'all-projects': flag,
  'all-history': flag, relocate: flag,
} as const
const protect = {
  ...write, scope: value, holder: value, year: value, 'confirm-rights': flag, 'contributors-authorized': flag,
  check: flag, site: value, 'block-search': flag, 'block-user': flag, 'edge-only': flag,
  badge: value, observatory: value, artifact: value, headers: flag,
}
const ticket = {
  id: value, 'shield-id': value, out: value, copy: value, 'preview-report': flag, 'confirm-report': value,
  observatory: value, 'dry-run': flag,
}
const delta = { base: value, head: value, scope: value, strict: flag, 'merge-base': flag }
const reverse = { ...write, id: value, out: value }
const groups = { migrate: move, shield: protect, receipt: ticket, audit: {}, check: delta,
  recover: { ...reverse, source: move.source }, revert: { ...reverse, list: flag }, wizard: {} }
const options = { ...common, ...move, ...protect, ...ticket, ...delta, list: flag } as const
type Command = keyof typeof groups

export function parseOptions(argv: string[], tty: boolean) {
  let args
  try { args = parseArgs({ args: argv, options, allowPositionals: true, strict: true, tokens: true }) }
  catch { throw new UsageError('Unknown option or missing value. Use --help for syntax.') }
  const v = args.values
  const input = args.positionals[0]
  if (args.positionals.length > 1 || (input && !Object.hasOwn(groups, input))) {
    throw new UsageError('Choose one command. Use --help for a list.')
  }
  const command = (input || 'wizard') as Command
  const seen = new Set<string>()
  for (const t of args.tokens) {
    if (t.kind !== 'option') continue
    if (!(Object.hasOwn(common, t.name) || Object.hasOwn(groups[command], t.name))) {
      throw new UsageError('--' + t.name + ' is not a ' + command + ' option.')
    }
    if (seen.has(t.name) && !['source', 'archive'].includes(t.name)) throw new UsageError('Repeated --' + t.name)
    if (t.value !== undefined && (!t.value.trim() || /[\0\r\n]/.test(t.value))) throw new UsageError('Invalid option value')
    seen.add(t.name)
  }
  if (v.apply && v['dry-run']) throw new UsageError('Choose --apply or --dry-run.')
  if (v.interactive && (input || v.json)) throw new UsageError('Use --interactive on its own without --json.')
  if (command === 'wizard' && v.json && input) throw new UsageError('The wizard requires interactive input.')
  const help = v.help || (!input && !v.interactive && (!tty || v.json))
  return { command, v, help }
}

export type Flags = ReturnType<typeof parseOptions>['v']

export function profile(v: Flags): Homes {
  return resolveHomes({
    home: v.home, project: v.project, claude: v['claude-home'], codex: v['codex-home'],
    sqlite: v['sqlite-home'], gemini: v['gemini-home'], cursor: v['cursor-home'],
    state: v['state-dir'], projectSlug: v['project-slug'],
    // A synthetic home must not inherit live application directories.
    env: v.home ? {} : process.env,
  })
}
export function migration(homes: Homes, v: Flags): MigrationOptions {
  const targets = [...new Set((v.to ?? 'codex').split(',').map(t => t.trim()))]
  if (targets.some(t => !['codex', 'gemini', 'cursor', 'claude', 'opencode'].includes(t))) {
    throw new UsageError('Targets are codex, gemini, cursor, opencode or claude.')
  }
  const format = v['opencode-format']
  if (format && (!targets.includes('opencode') || !['v1', 'v2'].includes(format))) {
    throw new UsageError('Use --opencode-format v1 or v2 with --to opencode.')
  }
  if ([v['assets-only'], v['sessions-only'], v['include-assets']].filter(Boolean).length > 1) {
    throw new UsageError('Choose one asset selection option.')
  }
  if (v['assets-only'] && (v.source || v.archive || v['all-projects'] || v['all-history'] || v.relocate)) {
    throw new UsageError('Remove session options when using --assets-only.')
  }
  if (v.source && v['all-projects']) throw new UsageError('Use explicit sources or --all-projects.')
  if (v.relocate && !v.source) throw new UsageError('Only use --relocate with explicit --source files.')
  const explicit = !!(v.source || v.archive)
  const history = !v['assets-only'] && (!v.archive || !!v.source || !!v['all-projects'])
  const native = targets.some(t => ['codex', 'claude', 'opencode'].includes(t))
  if ((v.source || v['sessions-only'] || v['all-projects']) && !native && !v.archive) {
    throw new UsageError('Include a session destination such as codex or opencode.')
  }
  if (v.source && !native) throw new UsageError('Specify a destination for --source.')
  if (v['assets-only'] && !targets.some(t => ['codex', 'gemini', 'cursor'].includes(t))) {
    throw new UsageError('Choose an asset target such as codex, gemini or cursor.')
  }
  if (v.provider && !/^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(v.provider)) throw new UsageError('Invalid provider ID.')
  return {
    homes, targets: targets as Destination[], sessions: v.source, archives: v.archive,
    output: v.out, history, assets: !v['sessions-only'] && (!explicit || !!v['include-assets']),
    allProjects: v['all-projects'], allHistory: v['all-history'], relocate: v.relocate, cli: v['codex-bin'],
    provider: v.provider, openCodeFormat: format as 'v1' | 'v2' | undefined, dryRun: !v.apply,
  }
}

export function protection(homes: Homes, v: Flags): ShieldOptions {
  if (v.check && v.apply) throw new UsageError('--check is read-only.')
  if (v.year && !/^[1-9]\d{3}$/.test(v.year)) throw new UsageError('Use a four-digit year.')
  if (!!v.badge !== !!v.observatory) throw new UsageError('Use --badge owner/repo with --observatory https://host.')
  if (!v.site && (v['edge-only'] || v['block-user'] || v['block-search'])) throw new UsageError('Supply --site for site policies.')
  if (v['edge-only'] && (v.badge || v.holder || v.scope || v.year || v['confirm-rights'] || v['contributors-authorized'])) {
    throw new UsageError('Site-only mode does not relicense a repository.')
  }
  if (v.headers && !v.artifact) throw new UsageError('Use --headers with --artifact.')
  if (v.artifact && (v.apply || v.site || v.badge || v.holder || v.scope || v['confirm-rights'])) {
    throw new UsageError('Artifact inspection is a separate read-only operation.')
  }
  return {
    homes, scope: v.scope, holder: v.holder, year: v.year ? Number(v.year) : undefined,
    confirmRights: v['confirm-rights'], contributorsAuthorized: v['contributors-authorized'], site: v.site,
    blockUser: v['block-user'], blockSearch: v['block-search'], check: v.check, dryRun: !v.apply,
    badge: v.badge ? { base: v.observatory!, repo: v.badge } : undefined,
  }
}

export const helpText = [
  'BYECLAUDE KIT  ' + VERSION + '  /  local migration & recovery',
  '',
  'byeclaude-kit [command] [options]    alias: byeclaude',
  'Run without arguments in a terminal for the four-step guide.',
  'Migrate, Shield, recover and revert default to --dry-run. Add --apply to write.',
  '',
  '  migrate    --to codex,gemini,cursor,opencode,claude    (default codex)',
  '             --source session.jsonl ...  --archive export.zip ...  --out DIR',
  '             --assets-only | --sessions-only | --include-assets',
  '             --all-projects  --all-history  --relocate  --opencode-format v1|v2',
  '             --provider ID  --codex-bin FILE  --project-slug NAME',
  '             Explicit inputs exclude unrelated assets unless --include-assets.',
  '  audit      Read-only, offline indicators. Findings require human review.',
  '  shield     --scope DIR  --holder NAME  --year YYYY  --confirm-rights',
  '             --contributors-authorized  --check  --badge OWNER/REPO --observatory URL',
  '             --site DIR [--edge-only] [--block-search] [--block-user]',
  '             --artifact FILE [--headers]   (package or OCI inspect JSON)',
  '  check      --base REF [--head HEAD] [--merge-base] [--scope DIR] [--strict]',
  '  receipt    [--id MIGRATION] [--shield-id SHIELD] [--out DIR]',
  '             [--copy x|xiaohongshu|v2ex|hn]   (clipboard only)',
  '             --observatory URL --preview-report  then  --confirm-report CODE',
  '  revert     --list | [--id SNAPSHOT] [--out DIR]   (default latest active)',
  '  recover    --id SESSION --source UNCHANGED_PROJECTION --out NEW_FILE',
  '',
  'Global       --json  --project DIR  --home DIR  --state-dir DIR  --version',
  '             --claude-home DIR  --codex-home DIR  --sqlite-home DIR',
  '             --gemini-home DIR  --cursor-home DIR  --help',
  'No analytics by default. No chat, path or project name in share cards.',
].join('\n')
