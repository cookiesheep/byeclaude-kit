import { randomUUID } from 'node:crypto'
import {
  CODEX_SIG_PREFIX, ToolIdMapper, decodeCodexReasoningSignature, hasValue, isObj, nowIsoUtc,
  parseImageUrlToClaudeBlock, pythonDumps, pythonStr, pythonTrim, sanitizeReadArgs, sourceOf, stripToolSchemaPatterns, trackSource,
  validatedImageDataUrl, wrapReasoning, type CanonicalConversation, type Obj,
} from './normalize.js'

type SessionOptions = { sessionId?: string, cwd?: string }
type ModelOptions = { model?: string, effort?: string }
export type ResponseOptions = ModelOptions & {
  lite?: boolean
  sessionId?: string
  sanitizeRead?: boolean
  splitBySource?: boolean
  allowReplayItems?: boolean
  allowRemoteImages?: boolean
}
export type ClaudeOptions = SessionOptions & {
  model?: string
  keepCodexSignatures?: boolean
  splitBySource?: boolean
  validateImages?: boolean
  allowRemoteImages?: boolean
}
type ToolPart = { type: 'input_text', text: string } | { type: 'input_image', image_url: string }

const field = (value: unknown) => hasValue(value) ? pythonStr(value) : ''

function sourced<T extends Obj>(item: T, block: Obj): T {
  const source = sourceOf(block)
  return source ? trackSource(item, source) : item
}

// Adjacent normalized messages may contain several source timestamps. Keep every
// boundary for native persistence, while preserving the compact wire format by default.
function groups(content: Obj[], split?: boolean): Obj[][] {
  if (!split) return [content]
  const chunks: Obj[][] = []
  let previous
  for (const block of content) {
    const source = sourceOf(block)
    const last = chunks.at(-1)
    if (!last || previous?.timestamp !== source?.timestamp || previous?.row !== source?.row) chunks.push([block])
    else last.push(block)
    previous = source
  }
  return chunks
}

function imageUrl(block: Obj, allowRemote = true): string | null {
  const src = isObj(block.source) ? block.source : {}
  if (src.type === 'url' && src.url) return allowRemote ? pythonStr(src.url) : null
  return validatedImageDataUrl(src.media_type || 'image/png', src.data || '')
}

function omittedImage(block: Obj): string {
  return isObj(block.source) && block.source.type === 'url'
    ? '[image omitted: url]' : '[unsupported content block omitted: image]'
}

function claudeImage(block: Obj, options: ClaudeOptions): Obj {
  const src = isObj(block.source) ? block.source : {}
  if (src.type === 'url' && options.allowRemoteImages !== false) {
    if (!options.validateImages || (typeof src.url === 'string' && /^https?:\/\//.test(src.url))) return block
  } else if (!options.validateImages && src.type !== 'url') return block
  else if (src.type === 'base64') {
    const url = validatedImageDataUrl(src.media_type, src.data)
    const validated = url && parseImageUrlToClaudeBlock(url)
    if (validated) return sourced(validated, block)
  }
  return sourced({ type: 'text', text: omittedImage(block) }, block)
}

export function renderToolResultForResponses(content: unknown, isError = false): string | ToolPart[] {
  const parts: ToolPart[] = []
  const add = (text: string) => parts.push({ type: 'input_text', text })
  if (isError) add('[tool execution error]')
  if (typeof content === 'string') add(content)
  else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isObj(block)) {
        add(pythonStr(block))
      } else if (block.type === 'text') add(field(block.text))
      else if (block.type === 'image') {
        const src = isObj(block.source) ? block.source : {}
        const url = src.type === 'base64' && validatedImageDataUrl(src.media_type || '', src.data || '')
        if (url) parts.push({ type: 'input_image', image_url: url })
        else add(src.type === 'url' && src.url ? '[image omitted: url]' : '[unsupported content block omitted: image]')
      } else add('[unsupported content block omitted: ' + pythonStr(block.type || 'unknown') + ']')
    }
  } else if (content != null) add(pythonDumps(content))
  if (parts.some(part => part.type === 'input_image')) return parts
  return parts.flatMap(part => part.type === 'input_text' ? [part.text] : []).join('\n')
}

function toolDefinition(tool: Obj) {
  const schema = [tool.input_schema, tool.parameters].find(hasValue)
  return {
    name: pythonStr(tool.name),
    ...(typeof tool.description === 'string' && { description: tool.description }),
    parameters: stripToolSchemaPatterns(schema ?? { type: 'object' }),
  }
}

export function convertToolsToResponses(tools: Obj[]): Obj[] {
  const result: Obj[] = []
  for (const tool of tools) {
    if (!isObj(tool)) continue
    if (tool.type === 'web_search_20250305') {
      const filters: Obj = {}
      for (const key of ['allowed_domains', 'blocked_domains']) {
        const value = tool[key]
        if ((Array.isArray(value) || typeof value === 'string') && value.length) filters[key] = [...value]
      }
      result.push({
        type: 'web_search', external_web_access: true, search_content_types: ['text', 'image'],
        ...(Object.keys(filters).length > 0 && { filters }),
      })
    } else if (tool.name) result.push({ type: 'function', ...toolDefinition(tool), strict: false })
  }
  return result
}

function responseGroup(
  input: Obj[], role: 'user' | 'assistant', group: Obj[], mapper: ToolIdMapper, options: ResponseOptions,
) {
  let parts: Obj[] = []
  function flush() {
    const first = parts[0]
    if (!first) return
    input.push(sourced({ type: 'message', role, content: parts }, first))
    parts = []
  }
  for (const block of group) {
    if (block.type === 'text') {
      const text = field(block.text)
      if (role === 'user' || text) parts.push(sourced({ type: role === 'user' ? 'input_text' : 'output_text', text }, block))
    } else if (role === 'user' && block.type === 'image') {
      const url = imageUrl(block, options.allowRemoteImages)
      if (url) parts.push(sourced({ type: 'input_image', image_url: url }, block))
      else if (options.allowRemoteImages === false) {
        // Keep an image-only turn visible without sending an external URL to the destination.
        parts.push(sourced({ type: 'input_text', text: omittedImage(block) }, block))
      }
    } else if (role === 'user' && block.type === 'tool_result') {
      flush()
      input.push(sourced({
        type: 'function_call_output', call_id: mapper.mapId(field(block.tool_use_id)),
        output: renderToolResultForResponses(block.content, Boolean(block.is_error)),
      }, block))
    } else if (role === 'assistant' && block.type === 'tool_use') {
      flush()
      const name = field(block.name)
      const args = isObj(block.input) ? block.input : {}
      input.push(sourced({
        type: 'function_call', call_id: mapper.mapId(field(block.id)), name,
        arguments: pythonDumps(options.sanitizeRead ? sanitizeReadArgs(name, args) : args),
      }, block))
    } else if (role === 'assistant' && block.type === 'thinking') {
      const replay = decodeCodexReasoningSignature(block.signature)
      if (replay) {
        flush()
        if (options.allowReplayItems !== false && Array.isArray(replay.meta.pre_items)) {
          for (const item of replay.meta.pre_items) if (isObj(item)) input.push(sourced(item, block))
        }
        if (replay.id !== '__codex_clock_meta__') {
          input.push(sourced({
            type: 'reasoning', id: replay.id, summary: [], encrypted_content: replay.encrypted_content,
          }, block))
        }
      } else {
        const text = pythonTrim(field(block.thinking))
        if (text) parts.push(sourced({ type: 'output_text', text: wrapReasoning(text) }, block))
      }
    }
  }
  flush()
}

export function toCodexResponsesRequest(
  conv: CanonicalConversation, options: ResponseOptions = {},
): Obj & { input: Obj[] } {
  const { model = 'gpt-6.3-astra', effort = 'high', lite = false, sessionId } = options
  const mapper = new ToolIdMapper()
  const input: Obj[] = []
  const tools = convertToolsToResponses(conv.tools)
  const request: Obj & { input: Obj[] } = {
    model, input, store: false, stream: true, parallel_tool_calls: !lite, text: { verbosity: 'low' },
  }
  if (effort && effort !== 'none') {
    request.reasoning = { effort, ...(lite && { context: 'all_turns' }) }
    request.include = ['reasoning.encrypted_content']
  }
  if (sessionId) request.prompt_cache_key = sessionId
  if (lite) {
    request.client_metadata = { ws_request_header_x_openai_internal_codex_responses_lite: 'true' }
    if (tools.length) input.push({ type: 'additional_tools', role: 'developer', tools })
    if (conv.system) input.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: conv.system }] })
  } else {
    if (conv.system) request.instructions = conv.system
    if (tools.length) request.tools = tools
  }
  for (const message of conv.messages) {
    for (const group of groups(message.content, options.splitBySource)) {
      responseGroup(input, message.role, group, mapper, options)
    }
  }
  return request
}

/** Legacy gateway interchange only. The native CLI resume format also needs visible events. */
export function toCodexRolloutLines(conv: CanonicalConversation, options: SessionOptions = {}): Obj[] {
  const sessionId = options.sessionId || randomUUID()
  const timestamp = nowIsoUtc()
  const rows: Obj[] = [{
    timestamp, type: 'session_meta',
    payload: {
      id: sessionId, timestamp, cwd: options.cwd ?? '.', originator: 'jsonl_bridge',
      ...(conv.system && { instructions: conv.system }),
    },
  }]
  const { input } = toCodexResponsesRequest(conv, { sessionId })
  for (const payload of input) rows.push(sourced({ timestamp, type: 'response_item', payload }, payload))
  return rows
}

function chatUser(messages: Obj[], blocks: Obj[], mapper: ToolIdMapper) {
  let parts: Obj[] = []
  function flush() {
    const first = parts[0]
    if (!first) return
    const content = parts.every(part => part.type === 'text') ? parts.map(part => part.text).join('\n') : parts
    messages.push(sourced({ role: 'user', content }, first))
    parts = []
  }
  for (const block of blocks) {
    if (block.type === 'tool_result') {
      flush()
      const toolId = mapper.mapId(field(block.tool_use_id))
      const output = renderToolResultForResponses(block.content, Boolean(block.is_error))
      let content: string
      if (typeof output === 'string') content = output
      else {
        // Tool messages have no image part. Place the images in the next user message.
        content = output.flatMap(part => part.type === 'input_text' ? [part.text] : []).join('\n')
          || '[image attached in following user message]'
        for (const part of output) {
          if (part.type === 'input_image') parts.push(sourced({ type: 'image_url', image_url: { url: part.image_url } }, block))
        }
      }
      messages.push(sourced({ role: 'tool', tool_call_id: toolId, content }, block))
    } else if (block.type === 'text' && block.text) {
      parts.push(sourced({ type: 'text', text: pythonStr(block.text) }, block))
    } else if (block.type === 'image') {
      const url = imageUrl(block)
      if (url) parts.push(sourced({ type: 'image_url', image_url: { url } }, block))
    }
  }
  flush()
}

export function toOpenaiChatRequest(
  conv: CanonicalConversation, { model = 'gpt-6.3-astra', effort = 'high' }: ModelOptions = {},
): Obj & { messages: Obj[] } {
  const mapper = new ToolIdMapper()
  const messages: Obj[] = []
  if (conv.system) messages.push({ role: 'developer', content: conv.system })
  for (const { role, content } of conv.messages) {
    if (role === 'user') {
      chatUser(messages, content, mapper)
      continue
    }
    const texts: string[] = []
    const calls: Obj[] = []
    for (const block of content) {
      if (block.type === 'thinking') {
        const text = pythonTrim(field(block.thinking))
        if (text) texts.push(wrapReasoning(text))
      } else if (block.type === 'text' && block.text) texts.push(pythonStr(block.text))
      else if (block.type === 'tool_use') {
        calls.push(sourced({
          id: mapper.mapId(field(block.id)), type: 'function',
          function: { name: field(block.name), arguments: pythonDumps(block.input || {}) },
        }, block))
      }
    }
    if (content[0] && (texts.length || calls.length)) {
      messages.push(sourced({
        role: 'assistant', content: texts.length ? texts.join('\n\n') : null,
        ...(calls.length > 0 && { tool_calls: calls }),
      }, content[0]))
    }
  }
  const request: Obj & { messages: Obj[] } = { model, messages, stream: true }
  if (effort && effort !== 'none') request.reasoning_effort = effort
  if (conv.tools.length) {
    request.tools = conv.tools.filter(tool => isObj(tool) && tool.name)
      .map(tool => ({ type: 'function', function: toolDefinition(tool) }))
  }
  return request
}

function claudeBlock(
  role: 'user' | 'assistant', block: Obj, mapper: ToolIdMapper, options: ClaudeOptions,
): Obj | undefined {
  if (role === 'assistant' && block.type === 'thinking') {
    const sig = block.signature
    if (typeof sig === 'string' && sig && (!sig.startsWith(CODEX_SIG_PREFIX) || options.keepCodexSignatures)) return block
    const text = pythonTrim(field(block.thinking))
    return text ? sourced({ type: 'text', text: wrapReasoning(text) }, block) : undefined
  }
  if (role === 'assistant' && block.type === 'tool_use') {
    const name = field(block.name)
    return sourced({
      type: 'tool_use', id: mapper.mapId(field(block.id)), name,
      input: sanitizeReadArgs(name, block.input || {}),
    }, block)
  }
  if (block.type === 'image') return claudeImage(block, options)
  if (role === 'user' && block.type === 'tool_result') {
    const content = 'content' in block ? block.content : ''
    return sourced({
      type: 'tool_result', tool_use_id: mapper.mapId(field(block.tool_use_id)),
      content: Array.isArray(content)
        ? content.map(part => isObj(part) && part.type === 'image' ? claudeImage(part, options) : part)
        : content,
      ...(block.is_error ? { is_error: true } : {}),
    }, block)
  }
  return block
}

export function toClaudeJsonlLines(conv: CanonicalConversation, options: ClaudeOptions = {}): Obj[] {
  const sessionId = options.sessionId || randomUUID()
  const now = nowIsoUtc()
  const mapper = new ToolIdMapper()
  const rows: Obj[] = []
  let parentUuid: string | null = null
  for (const { role, content } of conv.messages) {
    const assistant = role === 'assistant' && {
      type: 'message', model: options.model ?? 'claude-opus-5-5',
      id: 'msg_' + randomUUID().replaceAll('-', '').slice(0, 24),
    }
    for (const group of groups(content, options.splitBySource)) {
      const blocks = group.map(block => claudeBlock(role, block, mapper, options)).filter(isObj)
      const first = blocks[0]
      if (!first) continue
      const uuid = randomUUID()
      const timestamp = options.splitBySource ? sourceOf(first)?.timestamp ?? now : now
      rows.push(sourced({
        parentUuid, isSidechain: false, userType: 'external', cwd: options.cwd ?? '.', sessionId,
        version: 'jsonl_bridge-1.0', type: role, message: { role, content: blocks, ...assistant }, uuid, timestamp,
      }, first))
      parentUuid = uuid
    }
  }
  return rows
}
