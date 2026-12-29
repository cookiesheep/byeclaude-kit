import { hasValue, isObj, pythonStr, pythonTrim, type Obj } from './normalize-helpers.js'

export * from './normalize-helpers.js'

export type Message = { role: 'user' | 'assistant', content: Obj[] }
export type CanonicalConversation = {
  system: string | null
  messages: Message[]
  tools: Obj[]
  stats: Obj
}

export type Source = {
  timestamp?: string
  uuid?: string
  messageId?: string
  row?: Obj
  synthetic?: boolean
}

// Neither original records nor extra transport fields should be serialized into model requests.
const provenance = new WeakMap<Obj, Source>()

export function trackSource<T extends Obj>(value: T, source: Source): T {
  provenance.set(value, source)
  return value
}

export function sourceOf(value: Obj): Source | undefined {
  return provenance.get(value)
}

export type LoadOptions = {
  allHistory?: boolean
  dropDangling?: boolean
  /** Opt into linear transcripts only when the entire input lacks usable parent links. */
  linearFallback?: boolean
  /** Native projections group streamed calls before pairing their results. */
  groupParallelCalls?: boolean
}

export const CLAUDE_NOT_SENT_TYPES: ReadonlySet<string> = new Set([
  'file-history-snapshot', 'progress', 'queue-operation', 'last-prompt', 'thinking_drop',
  'credential_org', 'prompt_snapshot', 'prompt_render_point', 'deferred_tools_record',
])

export type ChainStats = {
  total_rows: number
  skipped_sidechain_or_internal: number
  siblings_added: number
  parallel_results_added: number
}

export type RepairStats = {
  merged_same_role: number
  dropped_orphan_results: number
  repaired_dangling_calls: number
  dropped_empty_messages: number
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const boundary = (row: Obj) => row.type === 'system' && row.subtype === 'compact_boundary'
const isLeaf = (row: Obj) => row.type === 'user' || row.type === 'assistant' || boundary(row)

function assistantId(row: Obj): string | undefined {
  return row.type === 'assistant' && isObj(row.message) && isId(row.message.id) ? row.message.id : undefined
}

function blocks(content: unknown): Obj[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? content.filter(isObj) : []
}

export function blocksOfClaudeLine(row: Obj): Obj[] {
  return isObj(row.message) ? blocks(row.message.content) : []
}

function collect<K>(groups: Map<K, Obj[]>, key: K, row: Obj): void {
  const bucket = groups.get(key)
  if (bucket) bucket.push(row)
  else groups.set(key, [row])
}

function lastAssistantPositions(rows: Obj[]): Map<string, number> {
  const positions = new Map<string, number>()
  rows.forEach((row, index) => {
    const id = assistantId(row)
    if (id) positions.set(id, index)
  })
  return positions
}

function insertAfter(rows: Obj[], additions: Map<number, Obj[]>, order: Map<Obj, number>): Obj[] {
  if (!additions.size) return rows
  const out: Obj[] = []
  rows.forEach((row, index) => {
    out.push(row)
    const extra = additions.get(index)
    if (!extra) return
    extra.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    for (const item of extra) out.push(item)
  })
  return out
}

type ChainContext = {
  valid: Obj[]
  order: Map<Obj, number>
  included: Set<unknown>
  stats: ChainStats
}

/** Streaming assistants can place chunks with a shared message id on distinct branches. */
function withSiblings(chain: Obj[], { valid, order, included, stats }: ChainContext): Obj[] {
  const replies = new Map<string, Obj[]>()
  const results = new Map<unknown, Obj[]>()
  for (const row of valid) {
    const mid = assistantId(row)
    if (mid) collect(replies, mid, row)
    if (row.type === 'user' && isId(row.parentUuid) && blocksOfClaudeLine(row).some(b => b.type === 'tool_result')) {
      collect(results, row.parentUuid, row)
    }
  }
  const additions = new Map<number, Obj[]>()
  for (const [mid, index] of lastAssistantPositions(chain)) {
    for (const sibling of replies.get(mid) ?? []) {
      if (!hasValue(sibling.uuid) || included.has(sibling.uuid)) continue
      included.add(sibling.uuid)
      collect(additions, index, sibling)
      stats.siblings_added++
      for (const result of results.get(sibling.uuid) ?? []) {
        if (hasValue(result.uuid) && included.has(result.uuid)) continue
        if (hasValue(result.uuid)) included.add(result.uuid)
        collect(additions, index, result)
        stats.parallel_results_added++
      }
    }
  }
  return insertAfter(chain, additions, order)
}

function resultIds(row: Obj): string[] {
  const result: string[] = []
  for (const b of blocksOfClaudeLine(row)) {
    if (b.type === 'tool_result' && hasValue(b.tool_use_id)) result.push(pythonStr(b.tool_use_id))
  }
  return result
}

function withParallelResults(expanded: Obj[], { valid, order, included, stats }: ChainContext): Obj[] {
  const last = lastAssistantPositions(expanded)
  const missing = new Map<string, number>()
  const found = new Set<string>()
  expanded.forEach((row, index) => {
    if (row.type === 'user') {
      for (const id of resultIds(row)) found.add(id)
    } else if (row.type === 'assistant') {
      // Recompute the final chunk after expansion so results never split a batch of calls.
      const mid = assistantId(row)
      const anchor = mid ? last.get(mid) ?? index : index
      for (const block of blocksOfClaudeLine(row)) {
        if (block.type === 'tool_use' && hasValue(block.id)) missing.set(pythonStr(block.id), anchor)
      }
    }
  })
  for (const id of found) missing.delete(id)
  const additions = new Map<number, Obj[]>()
  for (const row of valid) {
    if (!missing.size) break
    if (row.type !== 'user' || (hasValue(row.uuid) && included.has(row.uuid))) continue
    let anchor = -1
    for (const id of resultIds(row)) {
      const at = missing.get(id)
      if (at === undefined) continue
      anchor = Math.max(anchor, at)
      missing.delete(id)
    }
    if (anchor < 0) continue
    if (hasValue(row.uuid)) included.add(row.uuid)
    collect(additions, anchor, row)
    stats.parallel_results_added++
  }
  return insertAfter(expanded, additions, order)
}

export function extractClaudeActiveChain(
  rows: readonly Obj[], allHistory = false, linearFallback = false,
): [Obj[], ChainStats] {
  const stats: ChainStats = {
    total_rows: rows.length, skipped_sidechain_or_internal: 0, siblings_added: 0, parallel_results_added: 0,
  }
  const valid: Obj[] = []
  const byId = new Map<string, Obj>()
  const order = new Map<Obj, number>()
  rows.forEach((row, index) => {
    if (!isObj(row)) return
    if (hasValue(row.isSidechain) || (typeof row.type === 'string' && CLAUDE_NOT_SENT_TYPES.has(row.type))) {
      stats.skipped_sidechain_or_internal++
      return
    }
    valid.push(row)
    order.set(row, index)
    if (isId(row.uuid)) byId.set(row.uuid, row)
  })
  let current = valid.findLast(isLeaf)
  if (!current) return [[], stats]
  if (linearFallback && !valid.some(row => isId(row.parentUuid))) {
    const cut = allHistory ? 0 : Math.max(0, valid.findLastIndex(boundary))
    return [valid.slice(cut, valid.findLastIndex(isLeaf) + 1), stats]
  }
  const chain: Obj[] = []
  const included = new Set<unknown>()
  while (current) {
    if (isId(current.uuid) && included.has(current.uuid)) break
    if (hasValue(current.uuid)) included.add(current.uuid)
    chain.push(current)
    if (!allHistory && boundary(current)) break
    current = isId(current.parentUuid) ? byId.get(current.parentUuid) : undefined
  }
  const context = { valid, order, included, stats }
  const expanded = withSiblings(chain.reverse(), context)
  return [withParallelResults(expanded, context), stats]
}

function message(role: Message['role'], content: Obj[], origin?: Source): Message {
  const out = { role, content }
  const source = origin ?? (content[0] && sourceOf(content[0]))
  return source ? trackSource(out, source) : out
}

function mergeAdjacent(raw: readonly Obj[], stats: RepairStats): Message[] {
  const out: Message[] = []
  for (const msg of raw) {
    if (msg.role !== 'assistant' && msg.role !== 'user') continue
    const content = blocks(msg.content)
    if (!content.length) {
      stats.dropped_empty_messages++
      continue
    }
    const origin = sourceOf(msg)
    if (origin) for (const b of content) if (!sourceOf(b)) trackSource(b, origin)
    const previous = out.at(-1)
    if (previous?.role === msg.role) {
      for (const b of content) previous.content.push(b)
      stats.merged_same_role++
    } else {
      out.push(message(msg.role, content, origin))
    }
  }
  return out
}

function unavailable(call: Obj): Obj {
  return trackSource({
    type: 'tool_result', tool_use_id: pythonStr(call.id),
    content: '[migrated: tool result unavailable]', is_error: true,
  }, { ...sourceOf(call), synthetic: true })
}

/** Pair calls only against the immediately following user message. */
export function repairAndNormalizeMessages(
  rawMessages: readonly Obj[], dropDanglingToolUse = false,
): [Message[], RepairStats] {
  const stats = {
    merged_same_role: 0, dropped_orphan_results: 0, repaired_dangling_calls: 0, dropped_empty_messages: 0,
  }
  const merged = mergeAdjacent(rawMessages, stats)
  const out: Message[] = []
  for (let index = 0; index < merged.length; index++) {
    const current = merged[index]!
    if (current.role === 'user') {
      const keep = current.content.filter(b => b.type !== 'tool_result')
      stats.dropped_orphan_results += current.content.length - keep.length
      if (keep.length) out.push(message('user', keep, sourceOf(current)))
      else stats.dropped_empty_messages++
      continue
    }
    const calls = current.content.filter(b => b.type === 'tool_use' && hasValue(b.id))
    if (!calls.length) {
      out.push(current)
      continue
    }
    const next = merged[index + 1]
    const pending = new Set(calls.map(b => pythonStr(b.id)))
    const results: Obj[] = []
    const other: Obj[] = []
    if (next) {
      index++
      for (const b of next.content) {
        if (b.type !== 'tool_result') other.push(b)
        else if (pending.delete(hasValue(b.tool_use_id) ? pythonStr(b.tool_use_id) : '')) results.push(b)
        else stats.dropped_orphan_results++
      }
    }
    const missing = calls.filter(b => pending.has(pythonStr(b.id)))
    stats.repaired_dangling_calls += missing.length
    if (dropDanglingToolUse && missing.length) {
      current.content = current.content.filter(b => b.type !== 'tool_use' || (next && !pending.has(pythonStr(b.id))))
    } else {
      for (const call of missing) results.push(unavailable(call))
    }
    if (current.content.length) out.push(current)
    if (results.length || other.length) out.push(message('user', results.concat(other), next && sourceOf(next)))
  }
  return [out, stats]
}

// A sibling can finish before the last call in a streamed reply is emitted. Hold only
// result-only rows for calls in that same reply. A user prompt or different message
// ends the batch. Preserve the original rows and their individual timestamps.
function* groupedCalls(rows: Obj[]) {
  let batch: string | undefined
  const calls = new Set<string>()
  const results: Obj[] = []
  for (const row of rows) {
    if (batch && row.type === 'user') {
      const parts = blocksOfClaudeLine(row)
      if (parts.length && parts.every(b => b.type === 'tool_result' && hasValue(b.tool_use_id)
        && calls.has(pythonStr(b.tool_use_id)))) {
        results.push(row)
        continue
      }
    }
    const mid = assistantId(row)
    if (mid !== batch) {
      yield* results
      results.length = 0
      calls.clear()
      batch = mid
    }
    if (mid) for (const block of blocksOfClaudeLine(row)) {
      if (block.type === 'tool_use' && hasValue(block.id)) calls.add(pythonStr(block.id))
    }
    yield row
  }
  yield* results
}

export function loadClaudeRows(rows: readonly Obj[], options: LoadOptions = {}): CanonicalConversation {
  const [active, chain] = extractClaudeActiveChain(rows, options.allHistory, options.linearFallback)
  const raw: Message[] = []
  let lastId: string | undefined
  for (const row of options.groupParallelCalls ? groupedCalls(active) : active) {
    if ((row.type !== 'user' && row.type !== 'assistant') || !isObj(row.message)) continue
    const content = blocksOfClaudeLine(row)
    if (!content.length) continue
    const mid = assistantId(row)
    const source: Source = {
      row, messageId: mid,
      timestamp: isId(row.timestamp) ? row.timestamp : undefined,
      uuid: isId(row.uuid) ? row.uuid : undefined,
    }
    // Clone only the block envelope so sharing the same fixture object across rows is harmless.
    const tracked = content.map(b => trackSource({ ...b }, source))
    const previous = raw.at(-1)
    if (mid && mid === lastId && previous?.role === 'assistant') {
      for (const b of tracked) previous.content.push(b)
    } else {
      raw.push(message(row.type, tracked, source))
      lastId = mid
    }
  }
  const [messages, repairs] = repairAndNormalizeMessages(raw, options.dropDangling)
  const stats = { ...chain, ...repairs, canonical_messages: messages.length }
  return { system: null, messages, tools: [], stats }
}

export function loadClaudeJsonl(text: string, options: LoadOptions = {}): CanonicalConversation {
  const rows: Obj[] = []
  for (const line of text.split(/\r\n?|\n/)) {
    const content = pythonTrim(line)
    if (!content) continue
    try {
      const row: unknown = JSON.parse(content)
      if (isObj(row)) rows.push(row)
    } catch {
      // A session may be captured midway through an append. Recover other complete records.
    }
  }
  return loadClaudeRows(rows, options)
}
