import { createHash } from 'node:crypto'

export type Obj = Record<string, unknown>

export function isObj(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// A few gateway fields can be empty containers. Treat those the same as absent values.
export function hasValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (isObj(value)) return Object.keys(value).length > 0
  return Boolean(value)
}

// Python str.isspace() includes the four ASCII information separators and U+0085.
const whitespace = /[\p{White_Space}\x1c-\x1f]/gu
const space = /[\p{White_Space}\x1c-\x1f]/u

function stripEnds(value: string, character: RegExp): string {
  let start = 0
  let end = value.length
  while (start < end && character.test(value[start]!)) start++
  while (end > start && character.test(value[end - 1]!)) end--
  return value.slice(start, end)
}

export function pythonTrim(value: string): string {
  return stripEnds(value, space)
}

/** Preserve the separators and Unicode of JSON tool arguments produced by the gateway. */
export function pythonDumps(value: unknown, compact = false): string {
  const comma = compact ? ',' : ', '
  const colon = compact ? ':' : ': '
  function encode(v: unknown): string {
    if (Array.isArray(v)) return '[' + v.map(encode).join(comma) + ']'
    if (isObj(v)) {
      return '{' + Object.entries(v).filter(([, child]) => child !== undefined)
        .map(([key, child]) => JSON.stringify(key) + colon + encode(child)).join(comma) + '}'
    }
    if (typeof v === 'number') {
      if (Object.is(v, -0)) return '-0.0'
      if (v !== 0 && Math.abs(v) < 0.0001) return v.toExponential().replace(/e-(\d)$/, 'e-0$1')
    }
    return JSON.stringify(v) ?? 'null'
  }
  return encode(value)
}

// A small number of legacy gateways wrote non-string IDs. Convert them without
// invoking a user-supplied "toString" property from an untrusted JSON object.
export function pythonStr(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (Array.isArray(value)) return '[' + value.map(repr).join(', ') + ']'
  if (isObj(value)) {
    return '{' + Object.entries(value).map(([k, v]) => repr(k) + ': ' + repr(v)).join(', ') + '}'
  }
  return pythonDumps(value)
}

function repr(value: unknown): string {
  if (typeof value !== 'string') return pythonStr(value)
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
  const result = value.replace(/['"\\\p{C}\p{Z}]/gu, c => {
    if (c === quote || c === '\\') return '\\' + c
    if (c === '"' || c === "'" || c === ' ') return c
    if (c === '\t') return '\\t'
    if (c === '\n') return '\\n'
    if (c === '\r') return '\\r'
    const code = c.codePointAt(0)!
    const length = code <= 0xff ? 2 : code <= 0xffff ? 4 : 8
    return (length === 2 ? '\\x' : length === 4 ? '\\u' : '\\U') + code.toString(16).padStart(length, '0')
  })
  return quote + result + quote
}

export const REASONING_OPEN = '<previous_reasoning>'
export const REASONING_CLOSE = '</previous_reasoning>'
export const CODEX_SIG_PREFIX = 'ccp:codex:v1:'
export const MAX_SIG_ID_BYTES = 4 * 1024
export const MAX_SIG_META_BYTES = 256 * 1024
export const MAX_SIG_ENC_BYTES = 8 * 1024 * 1024
export const READ_OFFSET_REWRITE_THRESHOLD = 1_000_000
export const ALLOWED_IMAGE_MIMES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
export const VALID_CLAUDE_ID_RE = /^[A-Za-z0-9_-]+$/
export const NON_ID_CHAR_RE = /[^A-Za-z0-9_-]/gu

export function wrapReasoning(text: string): string {
  return REASONING_OPEN + '\n' + text + '\n' + REASONING_CLOSE
}

export function nowIsoUtc(): string {
  return new Date().toISOString()
}

export interface CodexReasoningReplay {
  id: string
  encrypted_content: string
  meta: Obj
}

// Only the header is decoded. The encrypted payload stays opaque, including any colons.
function decodePart(input: string, maxBytes: number): string | null {
  if (!input || /[^\x00-\x7f]/.test(input)) return null
  const padded = input + '='.repeat((4 - input.length % 4) % 4)
  let encoded = ''
  let pads = 0
  // urlsafe_b64decode ignores non-alphabet ASCII and incomplete padding.
  for (const c of padded) {
    if (c === '=') {
      const n = encoded.length % 4
      if (n >= 2 && n + ++pads >= 4) break
    } else if (/[A-Za-z0-9+/_-]/.test(c)) {
      encoded += c
      if (encoded.length > Math.ceil(maxBytes * 4 / 3)) return null
      pads = 0
    }
  }
  if (!encoded.length || (encoded.length % 4 !== 0 && encoded.length % 4 + pads < 4)) return null
  const bytes = Buffer.from(encoded, 'base64url')
  if (!bytes.length || bytes.length > maxBytes) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

function validPayload(text: string): boolean {
  if (!text.length) return false
  if (text.length <= MAX_SIG_ENC_BYTES) return true
  if (text.length > 2 * MAX_SIG_ENC_BYTES || !/[\ud800-\udbff][\udc00-\udfff]/.test(text)) return false
  let count = 0
  for (const _ of text) if (++count > MAX_SIG_ENC_BYTES) return false
  return true
}

export function encodeCodexReasoningSignature(replay: {
  id: string
  encrypted_content: string
  meta?: Obj
}): string | null {
  const { id, encrypted_content: payload, meta } = replay
  if (!id || Buffer.byteLength(id) > MAX_SIG_ID_BYTES || !validPayload(payload)) return null
  const parts = [Buffer.from(id).toString('base64url')]
  if (meta && Object.keys(meta).length) {
    const json = pythonDumps(meta, true)
    if (Buffer.byteLength(json) > MAX_SIG_META_BYTES) return null
    parts.push(Buffer.from(json).toString('base64url'))
  }
  return CODEX_SIG_PREFIX + parts.join('.') + ':' + payload
}

export function decodeCodexReasoningSignature(signature: unknown): CodexReasoningReplay | null {
  if (typeof signature !== 'string' || !signature.startsWith(CODEX_SIG_PREFIX)) return null
  const end = signature.indexOf(':', CODEX_SIG_PREFIX.length)
  if (end < 0) return null
  const encrypted_content = signature.slice(end + 1)
  if (!validPayload(encrypted_content)) return null
  const head = signature.slice(CODEX_SIG_PREFIX.length, end)
  const dot = head.indexOf('.')
  const id = decodePart(dot < 0 ? head : head.slice(0, dot), MAX_SIG_ID_BYTES)
  if (!id) return null
  if (dot < 0) return { id, encrypted_content, meta: {} }
  const metadata = decodePart(head.slice(dot + 1), MAX_SIG_META_BYTES)
  if (!metadata) return null
  try {
    const meta: unknown = JSON.parse(metadata)
    return isObj(meta) ? { id, encrypted_content, meta } : null
  } catch {
    return null
  }
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export class ToolIdMapper {
  private readonly forward = new Map<unknown, string>()
  private readonly used = new Set<string>()
  private readonly maxLen: number

  constructor(maxLen = 64) {
    this.maxLen = maxLen
  }

  mapId(rawId: unknown, prefix = 'toolu_'): string {
    const existing = this.forward.get(rawId)
    if (existing !== undefined) return existing
    const base = typeof rawId === 'string' ? pythonTrim(rawId) : ''
    let clean = base
    if (!VALID_CLAUDE_ID_RE.test(base) || base.length > this.maxLen || this.used.has(base)) {
      const safe = stripEnds(base.replace(NON_ID_CHAR_RE, '_'), /_/)
        || sha(prefix + this.forward.size).slice(0, 16)
      const digest = sha(base).slice(0, 8)
      const keep = Math.max(1, this.maxLen - prefix.length - digest.length - 1)
      const first = prefix + safe.slice(0, keep) + '_' + digest
      const candidate = first.length > this.maxLen ? prefix + digest : first
      clean = candidate
      for (let n = 1; this.used.has(clean); n++) {
        const suffix = '_' + n
        clean = candidate.slice(0, this.maxLen - suffix.length) + suffix
      }
    }
    this.forward.set(rawId, clean)
    this.used.add(clean)
    return clean
  }
}

export function validatedImageDataUrl(mediaType: unknown, data: unknown): string | null {
  if (typeof mediaType !== 'string' || !ALLOWED_IMAGE_MIMES.has(mediaType) || typeof data !== 'string') return null
  const compact = data.replace(whitespace, '')
  const padded = compact + '='.repeat((4 - compact.length % 4) % 4)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) return null
  return 'data:' + mediaType + ';base64,' + Buffer.from(padded, 'base64').toString('base64')
}

export function parseImageUrlToClaudeBlock(url: unknown): Obj | null {
  if (typeof url !== 'string') return null
  if (/^https?:\/\//.test(url)) return { type: 'image', source: { type: 'url', url } }
  if (!url.startsWith('data:')) return null
  const start = url.indexOf(';base64,')
  if (start < 0) return null
  const media_type = pythonTrim(url.slice(5, url.indexOf(';'))).toLowerCase()
  if (!ALLOWED_IMAGE_MIMES.has(media_type)) return null
  const data = url.slice(start + 8).replace(whitespace, '')
  return data ? { type: 'image', source: { type: 'base64', media_type, data } } : null
}

export function flattenSystemText(system: unknown): string | null {
  const keep = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && !s.startsWith('x-anthropic-billing-header:')
  if (typeof system === 'string') {
    const trimmed = pythonTrim(system)
    return keep(trimmed) ? trimmed : null
  }
  if (!Array.isArray(system)) return null
  return system.map((entry: unknown) => isObj(entry) ? entry.text : entry).filter(keep).join('\n\n') || null
}

const schemaMaps = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'])
const schemaLists = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems', 'items'])
const subSchemas = new Set([
  'additionalProperties', 'additionalItems', 'unevaluatedProperties', 'unevaluatedItems', 'contains',
  'propertyNames', 'not', 'if', 'then', 'else', 'contentSchema', 'items',
])

/** Only traverse schema positions. JSON in examples, defaults and const is literal. */
export function stripToolSchemaPatterns(schema: unknown): unknown {
  if (!isObj(schema)) return schema
  function clean(key: string, value: unknown): unknown {
    if (schemaMaps.has(key) && isObj(value)) {
      return Object.fromEntries(Object.entries(value).map(([name, child]) => [name, stripToolSchemaPatterns(child)]))
    }
    if (schemaLists.has(key) && Array.isArray(value)) return value.map(stripToolSchemaPatterns)
    return subSchemas.has(key) ? stripToolSchemaPatterns(value) : value
  }
  return Object.fromEntries(Object.entries(schema)
    .filter(([name]) => name !== 'pattern')
    .map(([name, value]) => [name, clean(name, value)]))
}

export function normalizeStrictJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(normalizeStrictJsonSchema)
  if (!isObj(schema)) return schema
  const out = Object.fromEntries(Object.entries(schema).map(([name, value]) => [name, normalizeStrictJsonSchema(value)]))
  if (isObj(out.properties)) out.required = Object.keys(out.properties)
  return out
}

export function sanitizeReadArgs(name: unknown, input: unknown): unknown {
  if (name !== 'Read' || !isObj(input)) return input
  const out = { ...input }
  if (out.pages === '') delete out.pages
  if (typeof out.offset === 'number' && Number.isInteger(out.offset) && out.offset >= READ_OFFSET_REWRITE_THRESHOLD) {
    delete out.offset
  }
  return out
}
