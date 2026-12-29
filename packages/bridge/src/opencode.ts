import { isObj, sanitizeReadArgs, sourceOf, validatedImageDataUrl, type Obj } from './normalize.js'
import { loadAny } from './conversion.js'
import { digest, getTitle, parseRecords } from './native.js'

export interface OpenCodeOptions {
  cwd: string
  format?: 'v1' | 'v2'
  title?: string
  model?: string
  provider?: string
  allHistory?: boolean
  fallbackTime?: string
}

const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
const at = (b: Obj) => Date.parse(sourceOf(b)?.timestamp || '')
function media(block: Obj) {
  const src = block.source
  if (!isObj(src) || src.type !== 'base64') return
  const url = validatedImageDataUrl(src.media_type, src.data)
  return url ? { url, mime: String(src.media_type), data: url.slice(url.indexOf(',') + 1) } : undefined
}
const plain = (text: unknown) => ({ type: 'text', text: String(text ?? '') })
function resultContent(content: unknown): Obj[] {
  if (!Array.isArray(content)) return [plain(content)]
  return content.filter(isObj).map(block => {
    const image = media(block)
    if (image) return { type: 'file', uri: image.url, mime: image.mime }
    return plain(block.text ?? '[Unsupported media retained in local source]')
  })
}

function toolPart(call: Obj, result: Obj | undefined, start: number, old: boolean) {
  const end = result && Number.isFinite(at(result)) ? at(result) : start
  const input = sanitizeReadArgs(call.name, isObj(call.input) ? call.input : {})
  const content = resultContent(result?.content ?? 'Missing tool result')
  if (!content.length) content.push(plain(''))
  const text = content.filter(part => part.type === 'text').map(part => part.text).join('\n')
  const failure = !result || result.is_error
  const name = String(call.name)
  if (old) return {
    type: 'tool', tool: name, callID: String(call.id),
    state: {
      input, time: { start, end }, metadata: {},
      ...(failure ? { status: 'error', error: text || 'Tool error' }
        : { status: 'completed', title: name, output: text }),
    },
  }
  return { type: 'tool', name, id: String(call.id), executed: true,
    time: { created: start, ran: start, completed: end },
    state: { input, content, ...(failure ? { status: 'error', error: { type: 'ToolError', message: text || 'Tool error' } }
      : { status: 'completed' }) } }
}

// The two public import formats have different message, tool and media envelopes.
// IDs are repeatable for the same source, in order, and scoped to its target directory.
export function toOpenCode(text: string, options: OpenCodeOptions) {
  const old = options.format === 'v1'
  const { rows } = parseRecords(text)
  const conv = loadAny(text, { allHistory: options.allHistory, linearFallback: true, groupParallelCalls: true })
  const seed = digest(JSON.stringify([digest(text), options.cwd, options.format ?? 'v2', !!options.allHistory]))
  const results = new Map<string, Obj>()
  const blocks = conv.messages.flatMap(message => message.content)
  for (const block of blocks) if (block.type === 'tool_result') results.set(String(block.tool_use_id), block)
  const first = blocks.map(at).find(Number.isFinite) ?? Date.parse(options.fallbackTime ?? '')
  const created = Number.isFinite(first) ? first : Date.now()
  let updated = created
  let serial = 0
  function id(prefix: string) {
    const counter = serial++
    const bits = BigInt(created) * 4096n + BigInt(counter)
    const sort = BigInt.asUintN(48, prefix === 'ses' ? ~bits : bits).toString(16).padStart(12, '0')
    return prefix + '_' + sort + digest(seed + ':' + counter).slice(0, 14)
  }
  const sessionID = id('ses')
  const messages: Obj[] = []
  let parentID = ''
  let fallbackTitle = ''
  const agent = 'build'
  let previous = created
  for (const msg of conv.messages) {
    // Tool results in this format belong to the assistant tool part, never another user prompt.
    const parts = msg.content.filter(b => b.type !== 'tool_result')
    if (!parts.length) continue
    const user = msg.role === 'user'
    const createdAt = parts.map(at).find(Number.isFinite) ?? previous
    let completed = createdAt
    const messageID = id('msg')
    const content: Obj[] = []
    const files: Obj[] = []
    let originalModel: string | undefined
    for (const block of parts) {
      const src = sourceOf(block)?.row?.message
      if (isObj(src) && typeof src.model === 'string') originalModel = src.model
      const start = Number.isFinite(at(block)) ? at(block) : createdAt
      completed = Math.max(completed, start)
      if (block.type === 'image') {
        const image = media(block)
        if (!image || !user) content.push(plain('[Image retained in local source]'))
        else if (old) content.push({ type: 'file', mime: image.mime, url: image.url })
        else files.push({ data: image.data, mime: image.mime, source: { type: 'inline' } })
      } else if (block.type === 'tool_use' && !user) {
        const result = results.get(String(block.id))
        if (result && Number.isFinite(at(result))) completed = Math.max(completed, at(result))
        content.push(toolPart(block, result, start, old))
      } else if (block.type === 'thinking' && block.thinking && !user) {
        content.push({ type: 'reasoning', text: String(block.thinking),
          time: old ? { start, end: start } : { created: start, completed: start } })
      } else if (block.type === 'text') content.push(plain(block.text))
      else content.push(plain('[Provider-specific item retained in local source]'))
    }
    const providerID = options.provider ?? 'anthropic'
    const modelID = options.model ?? originalModel ?? 'imported'
    const time = { created: createdAt, ...(!user ? { completed } : {}) }
    const textPart = content.filter(p => p.type === 'text').map(p => p.text).join('\n')
    if (user && !fallbackTitle) fallbackTitle = textPart.slice(0, 100)
    if (old) {
      if (!user && !parentID) throw Error('OpenCode v1 requires an initial user prompt')
      const info = { id: messageID, sessionID, role: msg.role, time, agent,
        ...(user ? { model: { providerID, modelID } } : { parentID, modelID, providerID, mode: agent,
          path: { cwd: options.cwd, root: options.cwd }, cost: 0, tokens }) }
      messages.push({ info, parts: content.map(p => ({ ...p, id: id('prt'), sessionID, messageID })) })
    } else if (user) {
      messages.push({ id: messageID, type: 'user', text: textPart, time, ...(files.length ? { files } : {}) })
    } else {
      messages.push({ id: messageID, type: 'assistant', agent, model: { providerID, id: modelID }, time, content })
    }
    if (user) parentID = messageID
    previous = completed
    updated = Math.max(updated, completed)
  }
  if (!parentID) throw Error('OpenCode import requires a user message')
  const title = getTitle(options.title ? [{ customTitle: options.title }] : rows, fallbackTitle)
  const info = { id: sessionID, projectID: 'global', title, time: { created, updated },
    ...(old ? { directory: options.cwd, slug: 'import-' + seed.slice(0, 8), version: '1.3.17' }
      : { location: { directory: options.cwd }, tokens, cost: 0 }) }
  return { info, messages }
}
