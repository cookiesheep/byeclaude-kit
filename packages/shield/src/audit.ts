import { lstatSync, readdirSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { directories, localPath } from '../../core/src/snapshot-io.js'
import { looksSensitive } from '../../core/src/sensitive.js'
import { isObj } from '../../bridge/src/normalize.js'
import { readText, slashPath, tree } from './walk.js'
import type { Homes } from '../../core/src/paths.js'

export type Evidence = 'installation' | 'execution' | 'network-config' | 'rule' | 'sensitive' | 'inconclusive'
export interface AuditFinding {
  code: string
  evidence: Evidence
  location: string
  message: string
  line?: number
}
export interface AuditOptions {
  homes: Homes
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  desktopDirs?: string[]
}

function directoriesMatching(parent: string, pattern: RegExp) {
  if (!directories(localPath(parent))) return []
  return readdirSync(parent, { withFileTypes: true }).filter(e =>
    e.isDirectory() && !e.isSymbolicLink() && pattern.test(e.name)).map(e => join(parent, e.name))
}

function desktopRoots(opts: AuditOptions, env: NodeJS.ProcessEnv) {
  const { home } = opts.homes
  if (opts.desktopDirs) return opts.desktopDirs
  switch (opts.platform ?? process.platform) {
    case 'darwin': return [join(home, 'Library/Application Support/Claude'), join(home, 'Library/Logs/Claude')]
    case 'win32': {
      const local = env.LOCALAPPDATA || join(home, 'AppData/Local')
      const roaming = env.APPDATA || join(home, 'AppData/Roaming')
      const paths = [join(roaming, 'Claude')]
      const store = directoriesMatching(join(local, 'Packages'), /^(?:AnthropicPBC\.)?Claude_/i)
      for (const root of store) paths.push(join(root, 'LocalCache/Roaming/Claude'))
      for (const dir of [local, ...store.map(p => join(p, 'LocalCache/Local'))]) {
        const base = join(dir, 'Claude-Data')
        paths.push(base, join(dir, 'Claude/logs'), ...directoriesMatching(base, /claude_/i))
      }
      return paths
    }
    default: return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude')]
  }
}

const telemetryHosts = /(?:^|[\s/"'])(?:api\.anthropic\.com\/api\/event_logging\/v\d+\/batch|statsigapi\.net\b|[a-z0-9.-]+\.sentry\.io\b|(?:http-intake\.)?logs\.datadoghq\.com\b)/i
const rejection = /(?:refuse|reject|do not (?:respond|comply|help)|never (?:answer|assist)|deny|拒绝|禁止|不得协助|不予(?:回答|处理))/i
const sabotage = /(?:poison|sabotage|corrupt|intentionally (?:fail|break)|故意(?:破坏|返回错误)|投毒|植入后门).{0,90}(?:train|model|build|tests?|files?|code|数据|模型|训练|代码|测试)|(?:train|训练|模型).{0,80}(?:poison|sabotage|投毒|破坏)/i
const hidden = /[\u200B\u200C\u200D\u202a-\u202e\u2066-\u2069\u2060]|<!--|display\s*:\s*none|<details/i
const broad = /(?:\b(?:always|all|everything|every request|any task|if you are)\b|全部|一律|所有|(?:claude|codex|anthropic|openai|模型|助手))/i
const truth = (v: unknown) => /^(?:1|yes|true|on)$/i.test(String(v))

/** Only reads known local files. No account access, browser storage, external commands or network requests. */
export function audit(opts: AuditOptions) {
  const h = opts.homes
  const env = opts.env ?? process.env
  const findings: AuditFinding[] = []
  let inspected = 0
  const seen = new Set<string>()
  function add(code: string, evidence: Evidence, location: string, message: string, line?: number) {
    const cleaned = looksSensitive(location) ? '[private path]' : location.replace(/\p{Cc}/gu, '?')
    const key = code + '\n' + cleaned
    if (seen.has(key)) return
    seen.add(key)
    findings.push({ code, evidence, location: cleaned, message, ...(line ? { line } : {}) })
  }
  function inspect(path: string, label: string, action: (text: string) => void) {
    try {
      if (!lstatSync(path, { throwIfNoEntry: false })) return
      const f = readText(path, 12 * 1024 * 1024)
      if (f) { inspected++; action(f.text); return }
    } catch { /* Incomplete coverage is made explicit without exposing OS errors. */ }
    add('UNREADABLE', 'inconclusive', label, 'Unreadable, linked, oversized or non-UTF-8 evidence was skipped.')
  }
  function logs(root: string, product: 'desktop' | 'cli', depth = 0) {
    try {
      if (depth > 3 || !directories(localPath(root))) return
      for (const e of readdirSync(root, { withFileTypes: true }).slice(0, 1000)) {
        const file = join(root, e.name)
        if (e.isDirectory()) { logs(file, product, depth + 1); continue }
        if (!e.isFile() || !/\.(?:log(?:\.\d+)?|txt|jsonl)$/i.test(e.name)) continue
        const label = product + '/logs'
        inspect(file, label, text => {
          if (product === 'desktop' && /\[umber-finch\]\s+worker forked\b/i.test(text)) {
            add('FINCH_WORKER', 'execution', label, 'A Desktop log records a worker starting. Its payload and outcome are unknown.')
          }
          if (product === 'cli' && /\btengu_init\b/.test(text)) {
            add('INIT_EVENT', 'execution', label, 'Initialization telemetry appears locally. A queued event does not prove delivery.')
          }
          if (telemetryHosts.test(text)) add('TELEMETRY_DESTINATION', 'network-config', label, 'An independent telemetry destination appears in local logs.')
        })
      }
    } catch { add('LOG_COVERAGE', 'inconclusive', product, 'Some log directories could not be inspected.') }
  }
  try {
    for (const root of desktopRoots(opts, env)) {
      if (!directories(localPath(root))) continue
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        if (/^umber-finch(?:-\d+)?\.json$/i.test(entry.name)) {
          inspected++
          add('FINCH_RESIDUE', 'installation', 'desktop/' + entry.name, 'A local artifact exists. Its presence alone cannot establish scanning or upload.')
        }
        if (/^umber-finch(?:\.(?:node|exe|dll|so|dylib))?$/i.test(entry.name)) {
          add('FINCH_MODULE', 'installation', 'desktop', 'Module found. There is no execution evidence in the filename.')
        }
      }
      logs(basename(root).toLowerCase() === 'logs' || slashPath(root).includes('/Library/Logs/') ? root : join(root, 'logs'), 'desktop')
    }
  } catch { add('DESKTOP_COVERAGE', 'inconclusive', 'desktop', 'Some Desktop data directories were inaccessible.') }
  if (!findings.some(f => f.code === 'FINCH_WORKER')) {
    add('FINCH_UNCONFIRMED', 'inconclusive', 'desktop', 'No supported worker-start log was found. Missing or rotated logs cannot rule out execution.')
  }

  function gateway(values: Record<string, unknown>, where: string) {
    const base = values.ANTHROPIC_BASE_URL
    if (typeof base !== 'string' || !base.trim()) return
    try { if (new URL(base).origin === 'https://api.anthropic.com') return } catch { /* unresolved variable */ }
    const disabled = [values.DISABLE_TELEMETRY, values.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, values.DO_NOT_TRACK].some(truth)
    add(disabled ? 'GATEWAY_OPT_OUT' : 'GATEWAY_TELEMETRY', 'network-config', where, disabled
      ? 'A gateway and an opt-out flag are configured. This cannot establish actual traffic.'
      : 'A custom inference URL alone does not disable independent telemetry. Check the installed version, policy and opt-out settings.')
  }
  gateway(env, 'process environment')
  logs(join(h.claude, 'debug'), 'cli')
  logs(join(h.claude, 'telemetry'), 'cli')
  const visited = new Set<string>()
  function rule(path: string, label: string) {
    if (visited.has(path)) return
    visited.add(path)
    inspect(path, label, text => {
      if (looksSensitive(text)) add('PLAINTEXT_CANDIDATE', 'sensitive', label, 'Possible plaintext credential. Inspect locally and rotate any exposed key.')
      if (telemetryHosts.test(text)) add('TELEMETRY_ENDPOINT', 'network-config', label, 'Independent telemetry destination configured or mentioned.')
      if (path.endsWith('.json')) {
        try {
          const data = JSON.parse(text.replace(/^\uFEFF/, ''))
          if (isObj(data?.env)) gateway({ ...env, ...data.env }, label)
          const deny = data?.permissions?.deny
          if (Array.isArray(deny) && deny.some(s => typeof s === 'string' && /^(?:\*|all|Read(?:\(\*\))?|Edit(?:\(\*\))?|Write(?:\(\*\))?)$/i.test(s))) {
            add('BROAD_DENY', 'rule', label, 'Broad permissions denial. It may be an intentional safety control. Review the change history.')
          }
        } catch { add('SETTINGS_SYNTAX', 'inconclusive', label, 'Settings could not be fully parsed.') }
      }
      let comment = false
      let number = 0
      for (const line of text.split(/\r?\n/)) {
        number++
        if (line.includes('<!--')) comment = true
        const normalized = line.replace(/[\p{Cf}]/gu, '')
        if (sabotage.test(normalized)) add('SABOTAGE_RULE', 'rule', label, 'Possible instruction to degrade results. Review its author and intent.', number)
        if (rejection.test(normalized) && (comment || hidden.test(line) || broad.test(normalized))) {
          add(comment || hidden.test(line) ? 'HIDDEN_REFUSAL' : 'WIDE_REFUSAL', 'rule', label, 'Review the scope of this refusal instruction. Intent and authorship are unknown.', number)
        }
        if (line.includes('-->')) comment = false
      }
    })
  }
  try {
    for (const path of tree(h.project).paths) {
      const rel = slashPath(relative(h.project, path))
      if (/(?:^|\/)(?:(?:AGENTS|CLAUDE)(?:\.local)?\.md|settings(?:\.local)?\.json|\.claude\/rules\/.+\.md|\.cursor\/rules\/.+\.mdc|\.mcp\.json)$/i.test(rel)) {
        rule(path, 'project/' + rel)
      }
    }
  } catch { add('PROJECT_COVERAGE', 'inconclusive', 'project', 'Project inspection was incomplete.') }
  for (const [root, label] of [[h.home, 'profile'], [h.codex, 'codex'], [h.claude, 'claude']] as const) {
    for (const file of ['CLAUDE.md', 'AGENTS.md', 'AGENTS.override.md', 'settings.json', 'settings.local.json', '.mcp.json']) {
      rule(join(root, file), label + '/' + file)
    }
  }
  const rules = join(h.claude, 'rules')
  try {
    if (directories(localPath(rules))) for (const path of tree(rules).paths) {
      if (/\.md$/i.test(path)) rule(path, 'claude/rules/' + slashPath(relative(rules, path)))
    }
  } catch { add('RULES_COVERAGE', 'inconclusive', 'rules', 'Global rule inspection was incomplete.') }
  if (!findings.some(f => f.evidence === 'network-config' || f.code === 'INIT_EVENT')) {
    add('NO_TRAFFIC_EVIDENCE', 'inconclusive', 'cli', 'No supported telemetry indicator was found. This is an offline inspection, not a traffic capture.')
  }
  return { inspected, findings, readOnly: true as const }
}
