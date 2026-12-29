import { createHash, randomUUID } from 'node:crypto'
import { fromResponsesItems, loadAny, toClaudeJsonlLines, toCodexResponsesRequest } from './conversion.js'
import { isObj, sourceOf, trackSource, type CanonicalConversation, type Obj } from './normalize.js'

export function digest(data: string | Uint8Array) {
  return createHash('sha256').update(data).digest('hex')
}

export function jsonl(rows: readonly Obj[]): string {
  return rows.map(row => JSON.stringify(row)).join('\n') + '\n'
}

const knownRoles = new Set(['user', 'assistant'])
const onlyObjects = (value: unknown): Obj[] => Array.isArray(value) ? value.filter(isObj) : []
const time = (value: unknown) => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(value)) return
  return Number.isFinite(Date.parse(value)) ? value : undefined
}
const seconds = (value: string) => Math.floor(Date.parse(value) / 1000)
const iso = (value: string) => new Date(value).toISOString()
const msgText = (item: Obj) => typeof item.content === 'string' ? item.content : onlyObjects(item.content)
  .map(part => typeof part.text === 'string' ? part.text : part.type === 'input_image' ? '[image]' : '')
  .filter(Boolean).join('\n')

export interface NativeOptions {
  cwd: string
  cliVersion: string
  sessionId?: string
  provider?: string
  title?: string
  /** Use source mtime when a transcript contains no timestamps at all. */
  fallbackTime?: string
  allHistory?: boolean
}

export function parseRecords(text: string) {
  const rows: Obj[] = []
  let invalid = 0
  for (const line of text.split(/\r\n?|\n/)) {
    if (!line.trim()) continue
    try {
      const data: unknown = JSON.parse(line.trim())
      if (isObj(data)) rows.push(data)
      else invalid++
    } catch { invalid++ }
  }
  return { rows, invalid }
}

export function getTitle(rows: readonly Obj[], fallback = 'Imported session') {
  const find = (key: string) => rows.findLast(row => !row.isSidechain && typeof row[key] === 'string'
    && (row[key] as string).trim())?.[key]
  const title = find('customTitle') ?? find('aiTitle') ?? find('summary') ?? fallback
  return String(title).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, 512) || 'Imported session'
}

function toolNote(item: Obj) {
  if (item.type === 'function_call') return '[tool · ' + String(item.name) + '] ' + String(item.arguments)
  if (item.type === 'function_call_output') {
    const value = typeof item.output === 'string' ? item.output : msgText({ content: item.output })
    return '[tool result · ' + String(item.call_id) + '] ' + value
  }
  return ''
}

function requireUuid(id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw Error('Invalid session UUID')
  return id.toLowerCase()
}

export function nativeItems(conv: CanonicalConversation) {
  return toCodexResponsesRequest(conv, {
    splitBySource: true, sanitizeRead: true, allowReplayItems: false, allowRemoteImages: false,
  }).input
}

// Preserve longitudinal timestamps and model history independently from the UI event stream.
// Codex app-server reconstructs visible turns from events. Function outputs are not user prompts.
export function toNativeRollout(text: string, options: NativeOptions) {
  const { rows: source, invalid } = parseRecords(text)
  const conv = loadAny(text, { linearFallback: true, allHistory: options.allHistory, groupParallelCalls: true })
  const items = nativeItems(conv)
  const firstUser = items.find(item => item.type === 'message' && item.role === 'user')
  if (!firstUser) throw Error('No resumable user input. Keep this session as a local archive.')
  if (!options.cliVersion.trim() || !options.cwd.trim()) throw Error('Missing Codex version or working directory')
  const id = requireUuid(options.sessionId ?? randomUUID())
  const first = items.map(item => time(sourceOf(item)?.timestamp)).find(Boolean)
  const created = iso(first ?? time(options.fallbackTime) ?? new Date().toISOString())
  const title = getTitle(options.title?.trim() ? [{ customTitle: options.title }] : source, msgText(firstUser).slice(0, 100))
  const rows: Obj[] = []
  const push = (timestamp: string, type: string, payload: Obj) => rows.push({ timestamp, type, payload })
  push(created, 'session_meta', {
    id, session_id: id, timestamp: created, cwd: options.cwd, originator: 'byeclaude-kit',
    cli_version: options.cliVersion, source: 'cli', model_provider: options.provider || 'openai',
    history_mode: 'legacy',
  })
  let turn: { id: string, start: string, last: string | null } | undefined
  let turns = 0
  let previous = created
  let latest = Date.parse(created)
  let inferred = 0
  let tools = 0
  const finish = () => {
    if (!turn) return
    push(previous, 'event_msg', {
      type: 'task_complete', turn_id: turn.id, last_agent_message: turn.last,
      started_at: seconds(turn.start), completed_at: seconds(previous),
      duration_ms: Math.max(0, Date.parse(previous) - Date.parse(turn.start)),
    })
    turn = undefined
  }

  for (const item of items) {
    const stamp = time(sourceOf(item)?.timestamp)
    if (!stamp) inferred++
    const ts = stamp ?? previous
    latest = Math.max(latest, Date.parse(ts))
    const user = item.type === 'message' && item.role === 'user'
    if (user && turn) finish()
    if (!turn) {
      turn = { id: randomUUID(), start: ts, last: null }
      turns++
      push(ts, 'event_msg', { type: 'task_started', turn_id: turn.id, started_at: seconds(ts),
        model_context_window: null, collaboration_mode_kind: 'default' })
    }
    if (user) {
      const images = onlyObjects(item.content).map(part => part.image_url)
        .filter(url => typeof url === 'string' && url.startsWith('data:image/'))
      push(ts, 'event_msg', { type: 'user_message', message: msgText(item),
        ...(images.length ? { images } : {}), local_images: [], local_audio: [], text_elements: [] })
    } else {
      if (item.type === 'function_call') tools++
      const note = toolNote(item)
      const message = note || (item.role === 'assistant' ? msgText(item) : '')
      if (message) {
        if (!note) turn.last = message
        push(ts, 'event_msg', { type: 'agent_message', message, phase: null, memory_citation: null })
      }
    }
    push(ts, 'response_item', item)
    previous = ts
  }
  finish()
  const day = created.slice(0, 10).replaceAll('-', '/')
  const file = 'rollout-' + created.slice(0, 19).replaceAll(':', '-') + '-' + id + '.jsonl'
  return {
    id, title, cwd: options.cwd, created, updated: new Date(latest).toISOString(),
    relativePath: 'sessions/' + day + '/' + file, body: jsonl(rows), turns, tools,
    stats: { ...conv.stats, inferredTimestamps: inferred, invalidRecords: invalid },
    firstUserText: msgText(firstUser), sourceDigest: digest(text),
  }
}
export type NativeRollout = ReturnType<typeof toNativeRollout>

function reverseItems(rows: Obj[]) {
  const items: Obj[] = []
  const visible: Obj[] = []
  const unrepresented = new Set<string>()
  for (const row of rows) {
    if (!isObj(row.payload)) continue
    const payload = row.payload
    const add = (target: Obj[], item: Obj) => target.push(trackSource(item, { timestamp: time(row.timestamp), row }))
    if (row.type === 'response_item') {
      if (payload.type === 'custom_tool_call') {
        add(items, { type: 'function_call', call_id: payload.call_id, name: payload.name,
          arguments: { input: payload.input } })
      } else if (payload.type === 'custom_tool_call_output') {
        add(items, { type: 'function_call_output', call_id: payload.call_id, output: payload.output })
      } else if (payload.type === 'reasoning' && !onlyObjects(payload.summary).length && payload.encrypted_content) {
        // Opaque records have no cross-provider plaintext. Keep the actual bytes only in local recovery.
        add(items, { ...payload, summary: [{ text: '[Encrypted reasoning retained in local source]' }] })
      } else {
        if (!['function_call', 'function_call_output', 'reasoning', 'message'].includes(String(payload.type))) {
          unrepresented.add(String(payload.type))
        }
        add(items, payload)
      }
    } else if (row.type === 'compacted' && typeof payload.message === 'string' && payload.message) {
      add(items, { type: 'message', role: 'user', content: '[Compaction summary]\n' + payload.message })
    } else if (row.type === 'event_msg' && (payload.type === 'user_message' || payload.type === 'agent_message')) {
      const role = payload.type === 'user_message' ? 'user' : 'assistant'
      add(visible, { type: 'message', role, content: payload.message })
    }
  }
  const hasUser = items.some(item => item.role === 'user')
  return { items: hasUser || !visible.length ? items : visible, unrepresented: [...unrepresented] }
}

export function toNativeClaude(text: string, options: Omit<NativeOptions, 'cliVersion'> & { model?: string }) {
  const { rows, invalid } = parseRecords(text)
  const { items, unrepresented } = reverseItems(rows)
  const conv = items.length ? fromResponsesItems(items) : loadAny(text, { linearFallback: true })
  const id = requireUuid(options.sessionId ?? randomUUID())
  const output = toClaudeJsonlLines(conv, {
    sessionId: id, cwd: options.cwd, model: options.model, splitBySource: true, keepCodexSignatures: false,
    validateImages: true, allowRemoteImages: false,
  })
  if (!output.some(row => row.type === 'user')) throw Error('No recoverable user input')
  let previous = time(rows[0]?.timestamp) ?? time(options.fallbackTime) ?? new Date().toISOString()
  for (const row of output) {
    row.version = 'byeclaude-kit'
    if (!knownRoles.has(String(row.type))) throw Error('Unexpected imported role')
    row.timestamp = previous = time(sourceOf(row)?.timestamp) ?? previous
  }
  if (options.title) output.push({ type: 'custom-title', customTitle: getTitle([{ customTitle: options.title }]), sessionId: id })
  return { id, body: jsonl(output), sourceDigest: digest(text), stats: { ...conv.stats, invalidRecords: invalid, unrepresented } }
}

// Write this *only* to the owner-private backup directory. Native clients cannot round-trip
// every provider extension (e.g. encrypted reasoning, abandoned branches or progress events).
export function recoveryRecord(source: Uint8Array, projection: string) {
  return JSON.stringify({ version: 1, sourceDigest: digest(source), projectionDigest: digest(projection),
    bytes: Buffer.from(source).toString('base64') })
}

export function recoverOriginal(record: string, projection: string): Buffer {
  const data: unknown = JSON.parse(record)
  if (!isObj(data) || data.version !== 1 || data.projectionDigest !== digest(projection) || typeof data.bytes !== 'string') {
    throw Error('Session changed or invalid recovery file')
  }
  const raw = Buffer.from(data.bytes, 'base64')
  if (digest(raw) !== data.sourceDigest) throw Error('Damaged recovery bytes')
  return raw
}
