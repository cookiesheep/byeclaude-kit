import {
  CODEX_SIG_PREFIX, VALID_CLAUDE_ID_RE, encodeCodexReasoningSignature, flattenSystemText,
  hasValue, isObj, loadClaudeRows, parseImageUrlToClaudeBlock, pythonDumps, pythonStr, pythonTrim, repairAndNormalizeMessages,
  sanitizeReadArgs, sourceOf, trackSource,
  type CanonicalConversation, type Obj, type LoadOptions,
} from './normalize.js'

export {
  convertToolsToResponses, renderToolResultForResponses, toClaudeJsonlLines,
  toCodexResponsesRequest, toCodexRolloutLines, toOpenaiChatRequest,
  type ClaudeOptions, type ResponseOptions,
} from './conversion-output.js'

const errorPrefix = '[tool execution error]'
const responseKinds = new Set(['message', 'function_call', 'function_call_output', 'reasoning'])
const objects = (list: unknown): Obj[] => Array.isArray(list) ? list.filter(isObj) : []

// Provenance stays outside the serialized conversation. After adjacent roles merge,
// each original response still has its own source record and timestamp.
function origin(record: Obj) {
  return sourceOf(record) ?? {
    row: record,
    ...(typeof record.timestamp === 'string' && { timestamp: record.timestamp }),
    ...(typeof record.uuid === 'string' && { uuid: record.uuid }),
  }
}

function finish(raw: Obj[], system: string[], tools: unknown, dropDangling = false): CanonicalConversation {
  const [messages, stats] = repairAndNormalizeMessages(raw, dropDangling)
  return {
    system: system.join('\n\n') || null,
    messages,
    tools: objects(tools),
    stats: { ...stats, canonical_messages: messages.length },
  }
}

function add(raw: Obj[], record: Obj, role: string, blocks: Obj[]) {
  if (blocks.length === 0) return
  const source = origin(record)
  for (const block of blocks) trackSource(block, source)
  raw.push(trackSource({ role, content: blocks }, source))
}

function toolCall(id: unknown, tool: Obj): Obj | undefined {
  if (!hasValue(id) || !hasValue(tool.name)) return
  const name = pythonStr(tool.name)
  const arg = tool.arguments
  let input: Obj = {}
  if (typeof arg === 'string') {
    try {
      const value: unknown = JSON.parse(arg)
      input = isObj(value) ? value : { raw: value }
    } catch {
      input = { raw: arg }
    }
  } else if (isObj(arg)) input = arg
  return { type: 'tool_use', id: pythonStr(id), name, input: sanitizeReadArgs(name, input) }
}

function toolResult(id: unknown, output: unknown, multipart: boolean): Obj[] {
  if (!hasValue(id)) return []
  const result: Obj = { type: 'tool_result', tool_use_id: pythonStr(id) }
  if (multipart && Array.isArray(output)) {
    const content: Obj[] = []
    for (const part of objects(output)) {
      if (part.type === 'input_text' || part.type === 'text') {
        const text = hasValue(part.text) ? pythonStr(part.text) : ''
        if (text === errorPrefix) result.is_error = true
        else content.push({ type: 'text', text })
      } else if (part.type === 'input_image') {
        const image = parseImageUrlToClaudeBlock(part.image_url)
        if (image) content.push(image)
      }
    }
    result.content = content.length === 0 ? '' : content
  } else {
    const text = typeof output === 'string' ? output : pythonDumps(output ?? null)
    if (text.startsWith(errorPrefix)) {
      result.is_error = true
      result.content = text.slice(errorPrefix.length).replace(/^\n+/, '')
    } else result.content = text
  }
  return [result]
}

function readParts(content: unknown, format: 'responses' | 'chat' | 'chat-text'): Obj[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  const blocks: Obj[] = []
  for (const part of objects(content)) {
    if (part.type === 'text' || (format === 'responses' && (part.type === 'input_text' || part.type === 'output_text'))) {
      if (typeof part.text === 'string' && part.text) blocks.push({ type: 'text', text: part.text })
    } else if (format === 'responses' && part.type === 'input_image') {
      const image = parseImageUrlToClaudeBlock(part.image_url || part.url)
      if (image) blocks.push(image)
    } else if (format === 'chat' && part.type === 'image_url') {
      const url = isObj(part.image_url) ? part.image_url.url : part.image_url
      const image = parseImageUrlToClaudeBlock(url)
      if (image) blocks.push(image)
    }
  }
  return blocks
}

function textOf(blocks: Obj[]) {
  return blocks.filter(block => block.type === 'text').map(block => block.text).join('\n\n')
}

export function fromResponsesItems(items: unknown[], instructions?: unknown, tools?: unknown): CanonicalConversation {
  const system: string[] = []
  if (typeof instructions === 'string' && pythonTrim(instructions)) system.push(pythonTrim(instructions))
  const raw: Obj[] = []
  for (const item of objects(items)) {
    switch (item.type || 'message') {
      case 'message': {
        const parts = readParts(item.content, 'responses')
        if (item.role === 'system' || item.role === 'developer') {
          const text = textOf(parts)
          if (text) system.push(text)
        } else if (item.role === 'user' || item.role === 'assistant') add(raw, item, item.role, parts)
        break
      }
      case 'reasoning': {
        const id = hasValue(item.id) ? pythonStr(item.id) : ''
        const encrypted = hasValue(item.encrypted_content) ? pythonStr(item.encrypted_content) : ''
        const thinking = objects(item.summary).map(part => part.text)
          .filter(text => typeof text === 'string' && text).join('\n\n')
        const signature = id && encrypted
          ? encodeCodexReasoningSignature({ id, encrypted_content: encrypted }) || ''
          : ''
        if (thinking || signature) add(raw, item, 'assistant', [{ type: 'thinking', thinking, signature }])
        break
      }
      case 'function_call': {
        const call = toolCall(hasValue(item.call_id) ? item.call_id : item.id, item)
        if (call) add(raw, item, 'assistant', [call])
        break
      }
      case 'function_call_output':
        add(raw, item, 'user', toolResult(item.call_id, 'output' in item ? item.output : '', true))
        break
    }
  }
  return finish(raw, system, tools)
}

export function fromChatMessages(messages: unknown[], tools?: unknown): CanonicalConversation {
  const system: string[] = []
  const raw: Obj[] = []
  for (const item of objects(messages)) {
    const { role, content } = item
    if (role === 'system' || role === 'developer') {
      const text = typeof content === 'string' ? pythonTrim(content) : textOf(readParts(content, 'chat-text'))
      if (text) system.push(text)
    } else if (role === 'user') {
      add(raw, item, role, readParts(content, 'chat'))
    } else if (role === 'assistant') {
      const blocks = readParts(content, 'chat-text')
      const thinking = item.reasoning_content
      if (typeof thinking === 'string' && thinking) blocks.unshift({ type: 'thinking', thinking, signature: '' })
      for (const entry of objects(item.tool_calls)) {
        const call = isObj(entry.function) && toolCall(entry.id, entry.function)
        if (call) blocks.push(call)
      }
      add(raw, item, role, blocks)
    } else if (role === 'tool') {
      add(raw, item, 'user', toolResult(item.tool_call_id, content, false))
    }
  }
  return finish(raw, system, tools)
}

function parseObject(text: string): Obj | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return isObj(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Accept UTF-8 text, including mixed or interrupted JSONL written while an agent was running. */
export function loadAny(text: string, options: LoadOptions = {}): CanonicalConversation {
  text = text.trim()
  if (!text) return { messages: [], stats: {}, tools: [], system: null }
  const doc = text.startsWith('{') ? parseObject(text) : undefined
  if (doc && Array.isArray(doc.input)) return fromResponsesItems(doc.input, doc.instructions, doc.tools)
  if (doc && Array.isArray(doc.messages)) {
    const messages = objects(doc.messages)
    if (messages.some(m => m.role === 'system' || m.role === 'developer' || m.role === 'tool' || 'tool_calls' in m)) {
      return fromChatMessages(messages, doc.tools)
    }
    for (const message of messages) trackSource(message, origin(message))
    const system = flattenSystemText(doc.system)
    return finish(messages, system ? [system] : [], doc.tools, options.dropDangling)
  }
  const rows = doc ? [doc] : text.split(/\r\n?|\n/).map(parseObject).filter(isObj)
  const codex = rows.slice(0, 20).some(row => !('parentUuid' in row) && (
    row.type === 'session_meta' || row.type === 'response_item' || (typeof row.type === 'string' && responseKinds.has(row.type))
  ))
  if (!codex) return loadClaudeRows(rows, options)
  let instructions: unknown
  const items: Obj[] = []
  for (const row of rows) {
    if (row.type === 'session_meta' && isObj(row.payload)) {
      instructions ||= row.payload.instructions
    } else if (row.type === 'response_item' && isObj(row.payload)) {
      items.push(trackSource(row.payload, origin(row)))
    } else if (typeof row.type === 'string' && responseKinds.has(row.type)) items.push(row)
  }
  return fromResponsesItems(items, instructions)
}

export function inspectConversation(conv: CanonicalConversation) {
  const counts = {
    messages: conv.messages.length, user_messages: 0, assistant_messages: 0,
    thinking_claude_signed: 0, thinking_codex_signed: 0, thinking_unsigned: 0,
    tool_use: 0, tool_result: 0, tool_result_errors: 0, images: 0, invalid_tool_ids: 0,
  }
  for (const { role, content } of conv.messages) {
    if (role === 'user') counts.user_messages++
    else counts.assistant_messages++
    for (const block of content) {
      if (block.type === 'thinking') {
        if (typeof block.signature !== 'string' || !block.signature) counts.thinking_unsigned++
        else if (block.signature.startsWith(CODEX_SIG_PREFIX)) counts.thinking_codex_signed++
        else counts.thinking_claude_signed++
      } else if (block.type === 'tool_use') {
        counts.tool_use++
        if (!hasValue(block.id) || !VALID_CLAUDE_ID_RE.test(pythonStr(block.id))) counts.invalid_tool_ids++
      } else if (block.type === 'tool_result') {
        counts.tool_result++
        if (block.is_error) counts.tool_result_errors++
        counts.images += objects(block.content).filter(part => part.type === 'image').length
      } else if (block.type === 'image') counts.images++
    }
  }
  return { counts, loader_stats: conv.stats }
}
