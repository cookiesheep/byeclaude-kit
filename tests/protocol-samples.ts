// These inputs are deliberately synthetic. No real user transcript is used in a fixture.
export const image = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/gif', data: ' R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==\n' },
}

export const say = (text: string) => ({ type: 'text', text })
export function ask(id: string, name = 'Read') {
  return { type: 'tool_use', name, id, input: { file_path: 'fixture.txt', pages: '', offset: 1000000 } }
}
export function result(id: string, content: unknown, error = false) {
  return { type: 'tool_result', tool_use_id: id, content, is_error: error }
}
export function line(n: number, parent: number | null, type: string, content: unknown, id?: string) {
  return { type, uuid: 'r' + n, parentUuid: parent === null ? null : 'r' + parent,
    timestamp: new Date(Date.UTC(2024, 1, 29, 23, 59, 52 + n)).toISOString(),
    message: { role: type, content, ...(id ? { id } : {}) } }
}
export const encode = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n'
export const branches = [
  line(0, null, 'user', 'legacy'),
  { ...line(1, 0, 'system', []), subtype: 'compact_boundary' },
  line(2, 1, 'user', [say('检查两项'), image]),
  line(3, 2, 'assistant', 'discarded', 'unused'),
  line(4, 2, 'assistant', [{ type: 'thinking', signature: 'ccp:codex:v1:!!!:invalid', thinking: 'notes' }], 'batch'),
  line(5, 4, 'assistant', [ask('slash/A')], 'batch'),
  line(6, 5, 'assistant', [ask('B', 'Count')], 'batch'),
  line(7, 5, 'user', [result('slash/A', [say('retry'), image,
    { type: 'image', source: { type: 'url', url: 'https://example.org/diagram.png' } }], true)]),
  line(8, 6, 'user', [result('B', '32')]),
  line(9, 8, 'assistant', 'first done', 'next'),
  { ...line(10, 9, 'user', 'hidden'), isSidechain: true },
  line(11, 9, 'user', 'second turn'),
  line(12, 11, 'assistant', [say('finished')], 'end'),
  { type: 'last-prompt', uuid: 'r13' },
]
const siblings = [
  line(0, null, 'user', 'read'),
  line(1, 0, 'assistant', [ask('sibling-A')], 'm'),
  line(2, 0, 'assistant', [ask('sibling-B')], 'm'),
  line(3, 1, 'user', [result('sibling-A', 'a')]),
  line(4, 2, 'user', [result('sibling-B', 'b')]),
  line(5, 4, 'assistant', 'summary', 'summary'),
]
const odd = {
  system: [{ type: 'text', text: 'x-anthropic-billing-header: synthetic' }, say('Fixture rules')],
  tools: [{ name: 'Match', description: 'fixture', input_schema: { type: 'object', properties: {
    pattern: { type: 'string', pattern: '[0-9]+' }, config: { type: 'object', default: { pattern: 'literal' } },
    list: { type: 'array', items: { type: 'string', pattern: '^x' } },
  } } }],
  messages: [
    { role: 'user', content: [result('absent', 'unused'), say('start')] },
    { role: 'user', content: [say('more')] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'note' }, ask('='.repeat(90)), ask('???')] },
    { role: 'user', content: [result('???', 'done'), say('next')] },
    { role: 'assistant', content: [say('now'), ask('trailing-id')] },
  ],
}
const codex = [
  { type: 'session_meta', payload: { instructions: 'test' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [
    { type: 'input_text', text: 'inspect' },
    { type: 'input_image', image_url: 'data:image/gif;base64,' + image.source.data.trim() },
  ] } },
  { type: 'response_item', payload: { type: 'reasoning', id: 'rs_demo', encrypted_content: 'opaque-data', summary: [{ type: 'summary_text', text: 'short' }] } },
  { type: 'response_item', payload: { type: 'function_call', name: 'Read', arguments: '{"offset":1000001,"pages":" ","file_path":"item"}', call_id: 'a+b' } },
  { type: 'response_item', payload: { type: 'function_call_output', output: [{ type: 'input_text', text: 'ok' }], call_id: 'a+b' } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'complete' }] } },
]
const chat = { messages: [
  { role: 'system', content: 'system' }, { role: 'user', content: 'one' },
  { role: 'assistant', content: 'lookup', tool_calls: [
    { type: 'function', id: 'a', function: { name: 'Search', arguments: '{bad json' } },
    { type: 'function', id: 'b', function: { name: 'Count', arguments: '{"q": "csv"}' } },
  ] },
  { role: 'tool', tool_call_id: 'a', content: 'A' }, { role: 'tool', tool_call_id: 'b', content: 'B' },
  { role: 'assistant', content: 'done' },
] }
const signed = { messages: [
  { role: 'user', content: [say('go')] },
  { role: 'assistant', content: [
    { type: 'thinking', signature: 'ccp:codex:v1:cnNfMQ:opaque', thinking: 'note' },
    { type: 'thinking', signature: 'ccp:codex:v1:cnNfMg.e30:opaque2', thinking: 'note' },
    { type: 'thinking', signature: 'ccp:codex:v1:broken', thinking: 'plain' },
    { type: 'thinking', signature: 'other', thinking: 'native' },
    say('check'),
  ] },
] }

export const samples: Array<{name:string, text:string, allHistory?:boolean, dropDangling?:boolean}> = [
  { name: 'branch', text: encode(branches) }, { name: 'history', text: encode(branches), allHistory: true },
  { name: 'sibling', text: encode(siblings) }, { name: 'repair', text: JSON.stringify(odd) },
  { name: 'drop', text: JSON.stringify(odd), dropDangling: true },
  { name: 'codex', text: encode(codex) }, { name: 'chat', text: JSON.stringify(chat) },
  { name: 'signatures', text: JSON.stringify(signed) },
  { name: 'responses', text: JSON.stringify({ input: codex.slice(1).map(item => item.payload), instructions: 'demo' }) },
  { name: 'empty', text: '' }, { name: 'truncated', text: encode(siblings) + '{"bad":\n' },
]
