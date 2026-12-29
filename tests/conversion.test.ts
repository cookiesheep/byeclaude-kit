import { describe, expect, it } from 'vitest'
import {
  convertToolsToResponses, fromChatMessages, fromResponsesItems, inspectConversation,
  loadAny, renderToolResultForResponses, toClaudeJsonlLines, toCodexResponsesRequest,
  toCodexRolloutLines, toOpenaiChatRequest,
} from '../packages/bridge/src/conversion.js'
import {
  encodeCodexReasoningSignature, sourceOf, wrapReasoning, type Obj,
} from '../packages/bridge/src/normalize.js'

const lines = (rows: Obj[]) => rows.map(row => JSON.stringify(row)).join('\r\n')
const text = (value: string) => ({ type: 'text', text: value })
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: ' YQ\n' } }
const url = 'data:image/png;base64,YQ=='
const remote = { type: 'image', source: { type: 'url', url: 'https://example.org/image.jpg' } }
const time = (index: number) => new Date(index * 1000).toISOString()
const envelope = (index: number, payload: Obj) => ({ type: 'response_item', timestamp: time(index), payload })
const msg = (role: string, content: unknown) => ({ type: 'message', role, content })

describe('input and source record boundaries', () => {
  it('never doubles the displayed text when both tracks are present', () => {
    const source = lines([
      { type: 'session_meta', payload: { instructions: '  one ' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'original' } },
      envelope(1, msg('developer', [text('two'), text('three')])),
      envelope(2, msg('user', 'original')),
      envelope(3, msg('assistant', 'answer')),
    ])
    const conv = loadAny('\ufeff' + source + '\r\n{')
    expect(conv.system).toBe('one\n\ntwo\n\nthree')
    expect(conv.messages).toEqual([
      { role: 'user', content: [text('original')] }, { role: 'assistant', content: [text('answer')] },
    ])
    expect(sourceOf(conv.messages[0]!.content[0]!)?.timestamp).toBe(time(2))
    expect(JSON.stringify(conv)).not.toContain('timestamp')
  })

  it('keeps source timestamps after same-role merges in both directions', () => {
    const source = lines([
      envelope(1, msg('user', 'first')), envelope(2, msg('user', 'second')),
      envelope(3, msg('assistant', 'one')), envelope(4, msg('assistant', 'two')),
    ])
    const conv = loadAny(source)
    expect(conv.messages).toHaveLength(2)
    expect(toCodexResponsesRequest(conv).input).toHaveLength(2)
    const items = toCodexResponsesRequest(conv, { splitBySource: true }).input
    expect(items.map(item => sourceOf(item)?.timestamp)).toEqual([1, 2, 3, 4].map(time))
    const rows = toClaudeJsonlLines(conv, { splitBySource: true, sessionId: 'fixture', model: 'example' })
    expect(rows.map(item => item.timestamp)).toEqual([1, 2, 3, 4].map(time))
    expect(rows.map(item => item.parentUuid)).toEqual([null, ...rows.slice(0, -1).map(item => item.uuid)])
    expect(new Set(rows.map(item => item.uuid)).size).toBe(4)
    expect((rows[2]!.message as Obj).id).toEqual((rows[3]!.message as Obj).id)
    expect(rows[2]).toMatchObject({ sessionId: 'fixture', message: { model: 'example' } })
    expect(loadAny(lines(rows)).messages).toEqual(conv.messages)
  })

  it('recognizes legacy single-object inputs, JSONL packets and empty input', () => {
    const conv = loadAny(JSON.stringify({ system: '  rules ', messages: [{ role: 'user', content: 'ok' }] }))
    const rows = toCodexRolloutLines(conv, { cwd: '.', sessionId: 'opaque' })
    expect(rows[0]).toMatchObject({ type: 'session_meta', payload: { id: 'opaque', cwd: '.', instructions: 'rules' } })
    expect(rows).toHaveLength(2)
    expect(loadAny(lines(rows)).messages).toEqual(conv.messages)
    expect(loadAny(JSON.stringify({ input: [msg('user', 'ok')] })).messages).toEqual(conv.messages)
    expect(loadAny(lines([msg('user', 'ok')])).messages).toEqual(conv.messages)
    expect(loadAny('  ')).toEqual({ system: null, messages: [], tools: [], stats: {} })
  })
})

describe('tool conversions', () => {
  it('pairs unusual IDs deterministically and sanitizes Read on native export only', () => {
    const source = {
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', id: 'not/valid',
          input: { doc: '中文', pages: '', offset: 1000000 } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'not/valid', content: 'ok' }] },
      ],
    }
    const conv = loadAny(JSON.stringify(source))
    const wire = toCodexResponsesRequest(conv).input
    expect(wire[0]!.arguments).toBe('{"doc": "中文", "pages": "", "offset": 1000000}')
    const native = toCodexResponsesRequest(conv, { sanitizeRead: true }).input
    expect(native[0]!.arguments).toBe('{"doc": "中文"}')
    expect(native[0]!.call_id).toMatch(/^[a-z0-9_-]+$/i)
    expect(native[1]!.call_id).toBe(native[0]!.call_id)
    expect(toClaudeJsonlLines(conv)[0]).toMatchObject({
      message: { content: [{ type: 'tool_use', input: { doc: '中文' }, id: native[0]!.call_id }] },
    })
    expect(conv.messages).toEqual(source.messages)
    expect(inspectConversation(conv).counts.invalid_tool_ids).toBe(1)
  })

  it('recovers malformed arguments, arrays and JSON tool errors without executing any call', () => {
    const conv = fromResponsesItems([
      { type: 'function_call', id: '1', name: 'A', arguments: '{bad' },
      { type: 'function_call', call_id: '2', name: 'A', arguments: '[1,2]' },
      { type: 'function_call', call_id: '3', name: 'Read', arguments: { pages: '', offset: 1000001 } },
      { type: 'function_call_output', call_id: '1', output: '[tool execution error]\n\nbad' },
      { type: 'function_call_output', call_id: '2', output: { pending: true } },
      { type: 'function_call_output', call_id: '3', output: null },
    ])
    expect(conv.messages[0]!.content.map(b => b.input)).toEqual([{ raw: '{bad' }, { raw: [1, 2] }, {}])
    expect(conv.messages[1]!.content.map(b => b.content)).toEqual(['bad', '{"pending": true}', 'null'])
    expect(inspectConversation(conv).counts).toMatchObject({ tool_use: 3, tool_result: 3, tool_result_errors: 1 })
    expect(toCodexResponsesRequest(conv).input[3]!.output).toBe('[tool execution error]\nbad')
  })

  it('coerces legacy non-string IDs without calling properties supplied by the input', () => {
    const ids = [true, 7, { toString: 'opaque' }]
    const conv = fromResponsesItems([
      ...ids.map(call_id => ({ type: 'function_call', name: 'A', call_id })),
      ...ids.map(call_id => ({ type: 'function_call_output', call_id, output: 'ok' })),
    ])
    expect(conv.messages[0]!.content.map(block => block.id)).toEqual(['True', '7', "{'toString': 'opaque'}"])
    const { input } = toCodexResponsesRequest(conv)
    expect(input.slice(3).map(item => item.call_id)).toEqual(input.slice(0, 3).map(item => item.call_id))
  })

  it('lifts images out of chat tool outputs into the following user message', () => {
    const conv = fromResponsesItems([
      { type: 'function_call', name: 'FetchDiagram', call_id: 'one' },
      { type: 'function_call_output', call_id: 'one', output: [
        { type: 'input_text', text: '[tool execution error]' }, { type: 'input_image', image_url: url },
      ] },
      msg('user', 'next'),
    ])
    const out = toOpenaiChatRequest(conv, { effort: 'none' })
    expect(out).not.toHaveProperty('reasoning_effort')
    expect(out.messages).toEqual([
      { role: 'assistant', content: null, tool_calls: [{ type: 'function', id: 'one', function: { name: 'FetchDiagram', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'one', content: '[tool execution error]' },
      { role: 'user', content: [{ type: 'image_url', image_url: { url } }, text('next')] },
    ])
    expect(inspectConversation(conv).counts).toMatchObject({ images: 1, tool_result_errors: 1 })
    expect(fromChatMessages(out.messages).messages[1]!.content[0]!.is_error).toBe(true)
  })

  it('preserves the ordering of text and image parts, omits unsupported media and URLs', () => {
    const parts = [text('start'), image, remote, { type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'YQ' } }, { type: 'document' }]
    expect(renderToolResultForResponses(parts, true)).toEqual([
      { type: 'input_text', text: '[tool execution error]' }, { type: 'input_text', text: 'start' },
      { type: 'input_image', image_url: url }, { type: 'input_text', text: '[image omitted: url]' },
      { type: 'input_text', text: '[unsupported content block omitted: image]' },
      { type: 'input_text', text: '[unsupported content block omitted: document]' },
    ])
    expect(renderToolResultForResponses([false, null, 4, text('end')])).toBe('False\nNone\n4\nend')
    const conv = loadAny(JSON.stringify({ messages: [{ role: 'user', content: [image, remote] }] }))
    expect(toCodexResponsesRequest(conv, { allowRemoteImages: false }).input[0]!.content)
      .toEqual([{ type: 'input_image', image_url: url }, { type: 'input_text', text: '[image omitted: url]' }])
  })

  it('validates images in both direct messages and nested tool results on native reverse migration', () => {
    const conv = fromResponsesItems([
      msg('user', [{ type: 'input_image', image_url: 'https://example.org/private.png' }]),
      { type: 'function_call', name: 'Diagram', call_id: 'image' },
      { type: 'function_call_output', call_id: 'image', output: [
        { type: 'input_image', image_url: 'data:image/png;base64,YQ' },
        { type: 'input_image', image_url: 'data:image/png;base64,?' },
        { type: 'input_image', image_url: 'https://example.org/private.png' },
      ] },
    ])
    const result = toClaudeJsonlLines(conv, { validateImages: true, allowRemoteImages: false })
    expect(JSON.stringify(result)).not.toContain('https://')
    expect((result[0]!.message as Obj).content).toEqual([text('[image omitted: url]')])
    expect((result[2]!.message as Obj).content).toEqual([{
      type: 'tool_result', tool_use_id: 'image', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } },
        text('[unsupported content block omitted: image]'), text('[image omitted: url]'),
      ],
    }])
  })

  it('retains search domain filters, strips schema constraints and uses correct lite prefixes', () => {
    const tools = [
      { type: 'web_search_20250305', allowed_domains: ['example.org'], blocked_domains: [] },
      { name: 'Find', description: 'lookup', input_schema: {}, parameters: { type: 'string', pattern: 'x' } },
      {},
    ]
    const expected = [
      { type: 'web_search', external_web_access: true, search_content_types: ['text', 'image'], filters: { allowed_domains: ['example.org'] } },
      { type: 'function', name: 'Find', strict: false, description: 'lookup', parameters: { type: 'string' } },
    ]
    expect(convertToolsToResponses(tools)).toEqual(expected)
    const conv = fromResponsesItems([msg('user', 'start')], 'rules', tools)
    const lite = toCodexResponsesRequest(conv, { lite: true, effort: 'low', sessionId: 'synthetic' })
    expect(lite).toMatchObject({ parallel_tool_calls: false, reasoning: { effort: 'low', context: 'all_turns' }, prompt_cache_key: 'synthetic' })
    expect(lite.input[0]).toEqual({ type: 'additional_tools', role: 'developer', tools: expected })
    expect(lite.input[1]).toEqual(msg('developer', [{ type: 'input_text', text: 'rules' }]))
    expect(toCodexResponsesRequest(conv, { effort: 'none' })).not.toHaveProperty('reasoning')
    expect(toOpenaiChatRequest(conv).tools).toEqual([
      { type: 'function', function: { name: 'Find', description: 'lookup', parameters: { type: 'string' } } },
    ])
  })
})

describe('thought provenance and fallbacks', () => {
  it('uses deterministic plain text for unsupported signatures and preserves signed native blocks', () => {
    const conv = fromResponsesItems([
      { type: 'reasoning', id: 'r1', encrypted_content: 'opaque', summary: [{ text: 'note' }] },
      msg('assistant', 'done'),
    ])
    const data = conv.messages[0]!.content
    data.push({ type: 'thinking', signature: 'native', thinking: 'private' })
    data.push({ type: 'thinking', signature: 'ccp:codex:v1:broken', thinking: ' incomplete ' })
    data.push({ type: 'thinking', thinking: 'local' })
    const rows = toClaudeJsonlLines(conv)
    expect((rows[0]!.message as Obj).content).toEqual([
      text(wrapReasoning('note')), text('done'), data[2], text(wrapReasoning('incomplete')), text(wrapReasoning('local')),
    ])
    expect((toClaudeJsonlLines(conv, { keepCodexSignatures: true })[0]!.message as Obj).content)
      .toEqual([data[0], data[1], data[2], data[3], text(wrapReasoning('local'))])
    expect(toCodexResponsesRequest(conv).input[0]).toEqual({ type: 'reasoning', id: 'r1', summary: [], encrypted_content: 'opaque' })
    expect(inspectConversation(conv).counts).toMatchObject({ thinking_codex_signed: 2, thinking_claude_signed: 1, thinking_unsigned: 1 })
  })

  it('does not replay arbitrary embedded metadata when importing untrusted sessions', () => {
    const prior = msg('developer', 'synthetic')
    const signature = encodeCodexReasoningSignature({
      id: '__codex_clock_meta__', encrypted_content: 'opaque', meta: { pre_items: [prior] },
    })
    const conv = loadAny(JSON.stringify({ messages: [{
      role: 'assistant', content: [{ type: 'thinking', signature }, text('yes')],
    }] }))
    expect(toCodexResponsesRequest(conv).input).toEqual([prior, msg('assistant', [{ type: 'output_text', text: 'yes' }])])
    expect(toCodexResponsesRequest(conv, { allowReplayItems: false }).input).toEqual([msg('assistant', [{ type: 'output_text', text: 'yes' }])])
  })

  it('imports chat reasoning and rejects unrecognized picture URL schemes', () => {
    const conv = loadAny(JSON.stringify({ messages: [
      { role: 'developer', content: [text('use tests')] },
      { role: 'user', content: [{ type: 'image_url', image_url: { url } }, { type: 'image_url', image_url: 'file:fixture' }] },
      { role: 'assistant', reasoning_content: 'earlier', content: 'finished', tool_calls: [] },
    ] }))
    expect(inspectConversation(conv).counts).toMatchObject({ images: 1, thinking_unsigned: 1 })
    expect(toOpenaiChatRequest(conv).messages).toEqual([
      { role: 'developer', content: 'use tests' },
      { role: 'user', content: [{ type: 'image_url', image_url: { url } }] },
      { role: 'assistant', content: wrapReasoning('earlier') + '\n\nfinished' },
    ])
  })
})
