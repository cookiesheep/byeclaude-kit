import { spawnSync } from 'node:child_process'
import { lstatSync, readdirSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { dictionary, mergeJson, mergeToml, parseSettings, type Dictionary, type ServerTable } from './mcp-edit.js'
import { convertServer, personalServer, readServer } from './mcp-transport.js'
import { repositoryRoot, trustedGit } from './trusted-bin.js'
import { sameDirectory, type Homes, type Target } from './paths.js'
import { isSensitiveName, looksSensitive } from './sensitive.js'
import { digest, directories, key, localPath, readRegular } from './snapshot-io.js'
import type { FileChange } from './snapshot.js'

export interface McpPlan {
  changes: FileChange[]
  warnings: string[]
  stats: { mcp: number, blocked: number }
}

type Scope = 'user' | 'shared' | 'local'
interface Source { path: string, scope: Scope, policy?: boolean }
interface Entry { scope: Scope, value: unknown }
interface Destination { target: Target, file: string, draft: boolean, servers: ServerTable }
const priority = { user: 0, shared: 1, local: 2 }

function read(path: string) {
  const resolved = localPath(path)
  if (!directories(dirname(resolved))) return
  const stat = lstatSync(resolved, { throwIfNoEntry: false })
  if (!stat) return
  if (stat.size > 32 * 1024 * 1024 || stat.isSymbolicLink()) throw Error('Unsafe MCP file')
  const file = readRegular(resolved)
  if (!file || file.links > 1) throw Error('Unsafe MCP file')
  return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.data), hash: file.hash, mode: file.mode }
}

function sources(homes: Homes, warnings: Set<string>): Source[] {
  const paths: Source[] = [
    { path: join(homes.home, '.mcp.json'), scope: 'user' },
    { path: join(homes.claude, '.mcp.json'), scope: 'user' },
    { path: join(homes.claude, '.claude.json'), scope: 'user' },
    { path: homes.claudeJson, scope: 'user' },
    { path: join(homes.project, '.claude.json'), scope: 'local' },
    { path: join(homes.project, '.mcp.json'), scope: 'shared' },
    { path: join(homes.project, '.claude', '.mcp.json'), scope: 'shared' },
  ]
  for (const [dir, scope] of [[homes.claude, 'user'], [join(homes.project, '.claude'), 'shared']] as const) {
    try {
      if (!directories(localPath(dir))) continue
      const names = readdirSync(dir).filter(name => /^(?:settings[^/]*|managed-settings)\.json$/i.test(name)).sort()
      for (const name of names) {
        const privateFile = scope === 'shared' && name !== 'settings.json'
        paths.push({ path: join(dir, name), scope: privateFile ? 'local' : scope, policy: /^managed-/i.test(name) })
      }
    } catch {
      warnings.add('Some MCP settings directories were inaccessible or linked. Review the source manually.')
    }
  }
  return paths
}

function ignoredProjectFile(homes: Homes, path: string) {
  const rel = relative(homes.project, path)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return true
  if (!repositoryRoot(homes.project)) return false
  try {
    const git = spawnSync(trustedGit(homes.project), ['-c', 'core.fsmonitor=false', '-C', homes.project,
      'check-ignore', '--quiet', '--', rel], { stdio: 'ignore', windowsHide: true, timeout: 5000 })
    return git.status !== 1
  } catch { return true }
}

function collect(homes: Homes, warnings: Set<string>) {
  const selected = new Map<string, Entry>()
  const disabled = new Set<string>()
  const visited = new Set<string>()
  let restricted = false

  function extract(settings: Dictionary, scope: Scope, policy = false) {
    if (settings.allowedMcpServers || settings.deniedMcpServers || settings.managedMcpServers
        || settings.allowManagedMcpServersOnly || settings.disableAllMcpServers || policy) restricted = true
    for (const list of [settings.disabledMcpServers, settings.disabledMcpjsonServers]) {
      if (Array.isArray(list)) for (const item of list) if (typeof item === 'string') disabled.add(item)
    }
    if (settings.hooks) warnings.add('Hooks and approval policies stay in the source client. No command was executed.')
    const outside = Object.fromEntries(Object.entries(settings).filter(([field, value]) =>
      field === 'env' || (typeof value === 'string' && isSensitiveName(field) && !/sessionid$/i.test(field))))
    if (looksSensitive(JSON.stringify(outside))) {
      warnings.add('Possible credentials in settings. Credentials and unrelated environment settings were not copied.')
    }
    const servers = settings.mcpServers
    if (servers === undefined || policy) return
    if (!dictionary(servers)) {
      warnings.add('An invalid MCP server table was skipped.')
      return
    }
    for (const [name, value] of Object.entries(servers)) {
      const prior = selected.get(name)
      if (prior) {
        warnings.add('Duplicate MCP names found. Local definitions take precedence over shared and user definitions.')
        if (priority[prior.scope] > priority[scope]) continue
      }
      selected.set(name, { scope, value })
    }
  }

  for (const source of sources(homes, warnings)) {
    const path = key(source.path)
    if (visited.has(path)) continue
    visited.add(path)
    try {
      const file = read(source.path)
      if (!file) continue
      const doc = parseSettings(file.text)
      const scope = source.scope === 'shared' && doc.mcpServers && ignoredProjectFile(homes, source.path)
        ? 'local' : source.scope
      extract(doc, scope, source.policy)
      if (source.scope !== 'user' || !dictionary(doc.projects)) continue
      for (const [folder, project] of Object.entries(doc.projects)) {
        if (dictionary(project) && sameDirectory(folder, homes.project)) extract(project, 'local')
      }
    } catch {
      warnings.add('An unreadable, ambiguous or unsafe MCP source was skipped. Check its structure locally.')
      if (source.policy) restricted = true
    }
  }
  return { selected, restricted, disabled }
}

function destination(homes: Homes, target: Target, scope: Scope, draft: boolean) {
  const file = target === 'codex' ? 'config.toml' : target === 'gemini' ? 'settings.json' : 'mcp.json'
  if (draft) return join(homes.state, 'mcp-review', digest(key(homes.project)).slice(0, 20), scope, file)
  const base = scope === 'user' ? homes[target] : join(homes.project, '.' + target)
  return join(base, file)
}

function savePlan(item: Destination, changes: FileChange[], warnings: Set<string>, added: Set<string>) {
  const { target, file, draft, servers } = item
  try {
    const original = read(file)
    const text = original?.text ?? ''
    const edited = target === 'codex' ? mergeToml(text, servers) : mergeJson(text, servers)
    if (edited.conflicts) warnings.add('Existing ' + target + ' MCP entries were preserved. Resolve name conflicts manually.')
    if (!edited.added.length) return
    // Never copy an existing inline secret into a plan or its preview. In Codex the
    // values in env_http_headers are variable names, not HTTP header values.
    const check = target === 'codex' ? text.replace(/^[ \t]*env_http_headers\s*=\s*\{[^{}\r\n]*\}\s*$/gm, '') : text
    if (looksSensitive(check) || (target !== 'codex' && text.trim() && looksSensitive(JSON.stringify(parseSettings(text))))) {
      warnings.add('A ' + target + ' destination may contain credentials. Remove them before merging.')
      return
    }
    changes.push({ path: file, data: edited.data, kind: draft ? 'mcp-review' : 'mcp',
      beforeHash: original?.hash ?? null, mode: original?.mode ?? 0o600 })
    if (!draft) for (const name of edited.added) added.add(name)
  } catch {
    warnings.add('A ' + target + ' destination was left untouched. Check its syntax, link status and permissions.')
  }
}

/** Build a write-free plan. No env expansion, OAuth requests, hooks or MCP processes. */
export function planMcp(homes: Homes, targets: readonly Target[]): McpPlan {
  const changes: FileChange[] = []
  const warnings = new Set<string>()
  const added = new Set<string>()
  const groups = new Map<string, Destination>()
  const { selected, restricted, disabled } = collect(homes, warnings)
  let blocked = 0
  for (const [name, entry] of selected) {
    const server = readServer(name, entry.value)
    if (typeof server === 'string') {
      warnings.add(server)
      blocked++
      continue
    }
    const personal = entry.scope === 'shared' && personalServer(server, homes.home)
    if (personal) warnings.add('An MCP definition contains a personal path. It was excluded from shared configuration.')
    const draft = entry.scope === 'local' || personal || restricted || server.disabled || disabled.has(name)
    if (draft) warnings.add('Private, disabled or managed MCP settings are isolated under mcp-review for manual approval.')
    let mapped = false
    for (const target of new Set(targets)) {
      const config = convertServer(server, target)
      if (!config) {
        warnings.add('Some MCP settings have no equivalent in ' + target + '. Review their transport or environment references.')
        continue
      }
      const file = destination(homes, target, entry.scope, draft)
      const group = groups.get(key(file)) ?? { file, target, draft, servers: new Map() }
      group.servers.set(name, config)
      groups.set(key(file), group)
      mapped = true
    }
    if (!mapped && targets.length) blocked++
  }
  for (const group of groups.values()) savePlan(group, changes, warnings, added)
  if (added.size) {
    if (targets.includes('codex')) warnings.add('New Codex MCP entries are disabled until reviewed. Project settings require trust.')
    if (targets.includes('gemini') || targets.includes('cursor')) {
      warnings.add('Review MCP commands before applying. A destination client may start a configured server when opened.')
    }
  }
  return { changes, warnings: [...warnings], stats: { mcp: added.size, blocked } }
}
