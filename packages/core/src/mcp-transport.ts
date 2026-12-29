import type { Target } from './paths.js'
import { type Dictionary, dictionary } from './mcp-edit.js'
import { isSensitiveName, looksSensitive, variableName } from './sensitive.js'
import { hasPersonalPath } from './assets-markdown.js'

type Pairs = Record<string, string>
interface Server {
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  env: Pairs
  headers: Pairs
  disabled: boolean
}

export const secretWarning = 'MCP server blocked. Remove embedded credentials and use environment references.'
const invalid = 'MCP server skipped. Invalid or ambiguous transport settings.'
const unsupported = 'MCP transport or server extensions require manual review. No fallback transport was enabled.'
const unsafe = 'MCP server blocked. Helper commands, inline script execution and process overrides require manual review.'
const identifier = /^[A-Za-z_]\w*$/
const referencePattern = /\$\{(?:env:)?([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g
const hasReferences = (value: string) => /\$[{A-Za-z_]|%[A-Za-z_]\w*%/.test(value)

function namedSecret(key: string, value: string) {
  if (!value || !isSensitiveName(key)) return false
  return !variableName(value.replace(/^(?:Bearer|Basic)\s+/i, ''))
}

function opaque(value: string) {
  return value.length >= 24 && /^[\w+/=-]+$/.test(value) && /[a-z]/.test(value)
    && /[A-Z]/.test(value) && /\d/.test(value)
}

function containsSecret(data: unknown, name = ''): boolean {
  if (typeof data === 'string') {
    if (namedSecret(name, data) || looksSensitive(data) || opaque(data)) return true
    if (/^https?:\/\//i.test(data)) {
      try {
        const address = new URL(data)
        if (address.username || address.password || address.hash) return true
        for (const [k, value] of address.searchParams) {
          if (namedSecret(k, value) || looksSensitive(value) || opaque(value)) return true
        }
        if (address.pathname.split('/').some(part => opaque(decodeURIComponent(part)))) return true
      } catch { return true }
    }
    return false
  }
  if (Array.isArray(data)) return data.some(item => containsSecret(item))
  return dictionary(data) && Object.entries(data).some(([key, item]) => looksSensitive(key) || containsSecret(item, key))
}

function pairs(value: unknown, header = false): Pairs | undefined {
  if (value === undefined) return {}
  if (!dictionary(value)) return
  const seen = new Set<string>()
  for (const [key, entry] of Object.entries(value)) {
    const canonical = header ? key.toLowerCase() : key
    if (seen.has(canonical) || /^(?:__proto__|constructor|prototype)$/i.test(key)) return
    seen.add(canonical)
    if (!(header ? /^[a-z\d!#$%&'*+.^_|\x60~-]+$/i : identifier).test(key) || typeof entry !== 'string') return
    if (header && /[\r\n]/.test(entry)) return
  }
  return value as Pairs
}

function invalidControl(text: string) {
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)
}

const known = new Set(['name', 'type', 'transport', 'command', 'args', 'env', 'cwd', 'url', 'httpUrl', 'headers',
  'disabled', 'enabled', 'description'])

/** Only transport fields cross the trust boundary. Provider OAuth, helpers and approval rules never do. */
export function readServer(name: string, raw: unknown): Server | string {
  if (looksSensitive(name) || opaque(name) || containsSecret(raw)) return secretWarning
  if (!/^[A-Za-z0-9_][\w.-]{0,127}$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)
      || !dictionary(raw)) return invalid
  if (raw.headersHelper !== undefined || raw.httpHeadersHelper !== undefined || raw.hooks !== undefined) return unsafe
  if (Object.keys(raw).some(key => !known.has(key))) return unsupported
  if (raw.type && raw.transport && raw.type !== raw.transport) return invalid
  const transport = raw.type ?? raw.transport ?? (raw.command ? 'stdio' : 'http')
  if (transport !== 'stdio' && transport !== 'http' && transport !== 'sse') return unsupported
  const env = pairs(raw.env)
  const headers = pairs(raw.headers, true)
  if (!env || !headers) return invalid
  if ((raw.enabled !== undefined && typeof raw.enabled !== 'boolean') ||
      (raw.disabled !== undefined && typeof raw.disabled !== 'boolean')) return invalid
  const disabled = raw.disabled === true || raw.enabled === false
  if (Object.values(env).some(invalidControl) || Object.values(headers).some(invalidControl)) return invalid
  if (transport === 'stdio') {
    if (raw.url !== undefined || raw.httpUrl !== undefined || raw.headers !== undefined) return invalid
    if (typeof raw.command !== 'string' || !raw.command.trim() || /[\r\n]/.test(raw.command)
        || invalidControl(raw.command)) return invalid
    if (raw.cwd !== undefined && (typeof raw.cwd !== 'string' || invalidControl(raw.cwd))) return invalid
    const args = raw.args ?? []
    if (!Array.isArray(args) || !args.every(a => typeof a === 'string' && !invalidControl(a))) return invalid
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] as string
      if (arg.startsWith('-') && isSensitiveName(arg) && !variableName(String(args[i + 1] ?? ''))) return secretWarning
    }
    const exe = raw.command.split(/[\\/]/).at(-1)!.replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase()
    if (/^(?:cmd|bash|sh|zsh|fish|powershell|pwsh|wscript|cscript|mshta|eval)(?:$|[. \t])/.test(exe)
      || /(?:&&|\|\||[;\x60]|\$\()/.test(raw.command)
      || args.some(a => /^(?:-e|-c|--eval|--eval=.+|--require|--import|--command|-encodedcommand)$/i.test(a))
      || Object.keys(env).some(key => /^(?:LD_PRELOAD|LD_LIBRARY_PATH|DYLD_.*|NODE_OPTIONS|BASH_ENV|PYTHONPATH|GIT_ASKPASS|PERL5OPT|RUBYOPT)$/i.test(key))) return unsafe
    return { transport, command: raw.command, args, cwd: raw.cwd, env, headers, disabled }
  }
  if (raw.command !== undefined || raw.args !== undefined || raw.env !== undefined ||
    raw.cwd !== undefined || (raw.url !== undefined && raw.httpUrl !== undefined)) return invalid
  const url = raw.url ?? raw.httpUrl
  if (typeof url !== 'string' || /[\r\n]/.test(url) || invalidControl(url)) return invalid
  try {
    const parsed = new URL(url.replace(referencePattern, 'variable'))
    if (!['http:', 'https:'].includes(parsed.protocol)) return invalid
    if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
      return 'MCP server blocked. External HTTP endpoints require encrypted transport.'
    }
  } catch { return invalid }
  return { transport, env, headers, disabled, url }
}

const envVar = (name: string, cursor: boolean) => '$' + '{' + (cursor ? 'env:' : '') + name + '}'
function interpolate(value: string, cursor: boolean) {
  return value.replace(referencePattern, (_, a?: string, b?: string, c?: string) => envVar(a ?? b ?? c!, cursor))
}

function codexServer(server: Server): Dictionary | undefined {
  const fields: Dictionary = { enabled: false }
  if (server.transport === 'stdio') {
    if ([server.command!, ...(server.args ?? []), server.cwd ?? ''].some(hasReferences)) return
    fields.command = server.command
    if (server.args?.length) fields.args = server.args
    if (server.cwd) fields.cwd = server.cwd
    const plain: [string, string][] = []
    const forward: string[] = []
    for (const [name, value] of Object.entries(server.env)) {
      if (variableName(value) === name) forward.push(name)
      else if (hasReferences(value)) return
      else plain.push([name, value])
    }
    if (plain.length) fields.env = Object.fromEntries(plain)
    if (forward.length) fields.env_vars = forward
  } else {
    if (server.transport === 'sse' || hasReferences(server.url!)) return
    fields.url = server.url
    const fixed: [string, string][] = []
    const inherited: [string, string][] = []
    for (const [name, value] of Object.entries(server.headers)) {
      const token = /^authorization$/i.test(name) && /^bearer\s+/i.test(value)
        ? variableName(value.replace(/^bearer\s+/i, '')) : undefined
      const variable = variableName(value)
      if (token) fields.bearer_token_env_var = token
      else if (variable) inherited.push([name, variable])
      else if (hasReferences(value)) return
      else fixed.push([name, value])
    }
    if (fixed.length) fields.http_headers = Object.fromEntries(fixed)
    if (inherited.length) fields.env_http_headers = Object.fromEntries(inherited)
  }
  return fields
}

function transportValues(server: Server) {
  return [server.command, server.cwd, server.url, ...server.args ?? [],
    ...Object.values(server.env), ...Object.values(server.headers)]
}

export function personalServer(server: Server, home: string) {
  const portable = (value: string) => value.replaceAll('\\', '/').toLowerCase()
  const profile = portable(home).replace(/\/+$/, '')
  return transportValues(server).some(value => value && (hasPersonalPath(value + '/') ||
    (profile && !/^[a-z]:$/.test(profile) && (portable(value) + '/').includes(profile + '/'))))
}

export function convertServer(server: Server, target: Target): Dictionary | undefined {
  if (transportValues(server).some(value => value && (/\$\{(?:env:)?CLAUDE_/i.test(value) ||
    value.replace(referencePattern, '').includes('$' + '{')))) return
  if (target === 'codex') return codexServer(server)
  const cursor = target === 'cursor'
  const result: Dictionary = cursor ? {} : { trust: false }
  const fmt = (s: string) => interpolate(s, cursor)
  const object = (values: Pairs) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, fmt(v)]))
  if (server.transport === 'stdio') {
    if (cursor && server.cwd) return
    result.command = fmt(server.command!)
    if (server.args?.length) result.args = server.args.map(fmt)
    if (Object.keys(server.env).length) result.env = object(server.env)
    if (server.cwd) result.cwd = fmt(server.cwd)
  } else {
    result[cursor || server.transport === 'sse' ? 'url' : 'httpUrl'] = fmt(server.url!)
    if (Object.keys(server.headers).length) result.headers = object(server.headers)
  }
  return result
}
