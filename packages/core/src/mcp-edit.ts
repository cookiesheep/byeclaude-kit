import { isDeepStrictEqual } from 'node:util'

export type Dictionary = Record<string, unknown>
export type ServerTable = Map<string, Dictionary>
export function dictionary(value: unknown): value is Dictionary {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

interface Node {
  value: unknown
  keys?: Map<string, Node>
  end: number
  comma?: number
}

// Parse JSONC into values with insertion offsets. A duplicate key is an ambiguous merge.
function parse(text: string): Node {
  let index = 0
  const fail = (): never => { throw Error('Invalid or ambiguous JSON configuration') }
  function trivia() {
    while (index < text.length) {
      if (/\s/u.test(text[index]!)) { index++; continue }
      if (text.startsWith('//', index)) {
        while (index < text.length && !/[\r\n]/.test(text[index]!)) index++
      } else if (text.startsWith('/*', index)) {
        const end = text.indexOf('*/', index + 2)
        if (end < 0) fail()
        index = end + 2
      } else break
    }
  }
  function string(): string {
    if (text[index] !== '"') fail()
    const from = index++
    while (index < text.length) {
      const next = text[index++]
      if (next === '"') return JSON.parse(text.slice(from, index))
      if (next === '\\') index++
    }
    return fail()
  }
  function value(depth = 0): Node {
    if (depth > 128) fail()
    trivia()
    if (text[index] === '"') return { value: string(), end: index }
    const start = index
    if (text[index] !== '{' && text[index] !== '[') {
      while (index < text.length && !/[\s,}\]/]/u.test(text[index]!)) index++
      return { value: JSON.parse(text.slice(start, index)), end: index }
    }
    const object = text[index++] === '{'
    const close = object ? '}' : ']'
    const keys = new Map<string, Node>()
    const list: unknown[] = []
    let comma: number | undefined
    trivia()
    while (text[index] !== close) {
      let name = ''
      if (object) {
        name = string()
        if (keys.has(name)) fail()
        trivia()
        if (text[index++] !== ':') fail()
      }
      const child = value(depth + 1)
      if (object) keys.set(name, child)
      else list.push(child.value)
      trivia()
      if (text[index] === close) { comma = child.end; break }
      if (text[index++] !== ',') fail()
      trivia()
    }
    return object
      ? { value: Object.fromEntries(Array.from(keys, ([k, v]) => [k, v.value])), keys, end: ++index, comma }
      : { value: list, end: ++index }
  }
  const node = value()
  trivia()
  if (index !== text.length || !node.keys) fail()
  return node
}

export function parseSettings(text: string) {
  return parse(text).value as Dictionary
}

export interface Edit {
  data: string
  added: string[]
  conflicts: number
}

export function mergeJson(text: string, servers: ServerTable): Edit {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const original = text
  if (!text.trim()) text += '{}' + eol
  const root = parse(text)
  const table = root.keys!.get('mcpServers')
  if (table && !table.keys) throw Error('Unexpected MCP table')
  const destination = table ?? root
  const pending: ServerTable = new Map()
  let conflicts = 0
  for (const [name, server] of servers) {
    const existing = table?.keys?.get(name)
    if (!existing) pending.set(name, server)
    else if (!isDeepStrictEqual(existing.value, server)) conflicts++
  }
  const added = [...pending.keys()]
  if (!added.length) return { data: original, added, conflicts }

  const gap = text.match(/\n([ \t]+)"/)?.[1] ?? '  '
  const margin = table ? gap : ''
  const content = Object.fromEntries(pending)
  const serialized = JSON.stringify(table ? content : { mcpServers: content }, null, gap)
    .split('\n').slice(1, -1).map(line => margin + line).join(eol)
  const end = destination.end - 1
  const prefix = destination.comma === undefined ? text.slice(0, end)
    : text.slice(0, destination.comma) + ',' + text.slice(destination.comma, end)
  // Keep all trivia and comments. Move the closing indent behind the inserted records.
  const boundary = prefix.lastIndexOf('\n') + 1
  const standalone = boundary > 0 && !prefix.slice(boundary).trim()
  const data = (standalone ? prefix.slice(0, boundary) : prefix + eol)
    + serialized + eol + (standalone ? prefix.slice(boundary) : margin) + text.slice(end)
  parse(data)
  return { data, added, conflicts }
}

// Emit TOML only for our own subset of scalar fields, string arrays and flat string tables.
const tomlKey = (name: string) => /^[\w-]+$/.test(name) ? name : JSON.stringify(name)
function tomlValue(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(tomlValue).join(', ') + ']'
  if (dictionary(value)) return '{ ' + Object.entries(value).map(([key, item]) =>
    tomlKey(key) + ' = ' + tomlValue(item)).join(', ') + ' }'
  throw Error('Unsupported MCP value')
}

function keys(path: string): string[] {
  // Quoted names such as a.b are one key. Refuse unconventional escapes rather than guess.
  const out: string[] = []
  const regex = /(?:[\w-]+|'[^'\r\n]*'|"(?:[^"\\\r\n]|\\.)*")/y
  let i = 0
  while (i < path.length) {
    regex.lastIndex = i
    const key = regex.exec(path)?.[0]
    if (!key) throw Error('Malformed TOML key')
    out.push(key.startsWith('"') ? JSON.parse(key) : key.startsWith("'") ? key.slice(1, -1) : key)
    i += key.length
    if (i === path.length) break
    const dot = path.slice(i).match(/^\s*\.\s*/)?.[0]
    if (!dot || (i += dot.length) === path.length) throw Error('Malformed TOML dot path')
  }
  if (!out.length) throw Error('Empty TOML key')
  return out
}

// Identify occupied tables without reserializing unrelated TOML or matching headers inside values.
function occupied(text: string) {
  const names = new Set<string>()
  let section: string[] = []
  let line = ''
  let quote = ''
  let equals = -1
  const stack: string[] = []
  function statement() {
    const trimmed = line.trim()
    if (trimmed) {
      const header = trimmed.startsWith('[')
      if (header) {
        const width = trimmed.startsWith('[[') ? 2 : 1
        if (!trimmed.endsWith(']'.repeat(width))) throw Error('Malformed TOML table')
        section = keys(trimmed.slice(width, -width).trim())
        if (width === 2 && section[0] === 'mcp_servers') throw Error('Unexpected MCP array')
      } else if (equals < 0 || !line.slice(equals + 1).trim()) throw Error('Malformed TOML assignment')
      const path = header ? section : [...section, ...keys(line.slice(0, equals).trim())]
      if (path[0] === 'mcp_servers') {
        if (path.length === 1 && !header) throw Error('Inline root table cannot be extended')
        if (path[1] !== undefined) names.add(path[1].toLowerCase())
      }
    }
    line = ''
    equals = -1
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quote) {
      if (quote.length === 1 && ch === '\n') throw Error('Unclosed TOML string')
      if (ch === '\\' && quote[0] === '"') {
        line += ch + text[++i]
      } else if (text.startsWith(quote, i)) {
        line += quote
        i += quote.length - 1
        quote = ''
      } else line += ch
      continue
    }
    if (ch === '#') {
      const end = text.indexOf('\n', i)
      if (end < 0) break
      i = end - 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch
      line += quote
      i += quote.length - 1
      continue
    }
    if (ch === '\n' && !stack.length) { statement(); continue }
    if (ch === '[' || ch === '{') stack.push(ch)
    if ((ch === ']' && stack.pop() !== '[') || (ch === '}' && stack.pop() !== '{')) {
      throw Error('Unbalanced TOML')
    }
    if (ch === '=' && !stack.length && equals === -1) equals = line.length
    line += ch
  }
  if (quote || stack.length) throw Error('Unclosed TOML value')
  statement()
  return names
}

export function mergeToml(text: string, servers: ServerTable): Edit {
  const names = occupied(text)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const added: string[] = []
  const additions: string[] = []
  let conflicts = 0
  for (const [name, fields] of servers) {
    const block = ['[mcp_servers.' + tomlKey(name) + ']',
      ...Object.entries(fields).map(([key, value]) => tomlKey(key) + ' = ' + tomlValue(value))].join(eol)
    if (names.has(name.toLowerCase())) {
      if (!text.includes(block)) conflicts++
      continue
    }
    names.add(name.toLowerCase())
    added.push(name)
    additions.push(block)
  }
  if (!added.length) return { data: text, added, conflicts }
  const sep = text ? (text.endsWith('\n') ? eol : eol + eol) : ''
  const data = text + sep + additions.join(eol + eol) + eol
  occupied(data)
  return { data, added, conflicts }
}
