import { expect, it } from 'vitest'
import {
  jsonl, parseRecords, recoverOriginal, recoveryRecord, toNativeClaude, toNativeRollout,
} from '../packages/bridge/src/native.js'
import { toOpenCode } from '../packages/bridge/src/opencode.js'
import { ask, branches, encode, line, result, say } from './protocol-samples.js'
import { isObj, loadClaudeJsonl, type Obj } from '../packages/bridge/src/normalize.js'

const id = '84010a85-6445-407b-a653-d8648943f34f'
const options = { cwd: process.cwd(), cliVersion: '0.180.0', sessionId: id }
const sample = encode([...branches, { type: 'custom-title', customTitle: 'Two rounds', sessionId: id }])
const select = (text: string, kind: string) => parseRecords(text).rows
  .filter(row => row.type === kind).map(row => row.payload).filter(isObj)

// The active branch ends on A. The result for B arrived before the final chunk of the same reply.
const interleaved = [
  line(0, null, 'user', 'read three'),
  line(1, 0, 'assistant', [ask('a')], 'same'),
  line(2, 1, 'assistant', [ask('b')], 'same'),
  line(3, 2, 'user', [result('b', 'result B')]),
  line(4, 2, 'assistant', [ask('c')], 'same'),
  line(5, 4, 'user', [result('c', 'result C')]),
  line(6, 1, 'user', [result('a', 'result A')]),
  line(7, 6, 'assistant', 'done', 'last'),
]

it('preserves all three interleaved tool results and source times in the Codex projection', () => {
  const projection = toNativeRollout(encode(interleaved), options)
  const items = select(projection.body, 'response_item')
  expect(items.slice(1, 4)).toMatchObject(['a', 'b', 'c'].map(call_id => ({ type: 'function_call', call_id })))
  expect(items.slice(4, 7)).toMatchObject(['b', 'c', 'a'].map(call_id => ({
    type: 'function_call_output', call_id, output: 'result ' + call_id.toUpperCase(),
  })))
  const times = parseRecords(projection.body).rows.filter(r => r.type === 'response_item').map(r => r.timestamp)
  expect(times).toEqual([0, 1, 2, 4, 3, 5, 6, 7].map(i => interleaved[i]!.timestamp))
  expect(projection.stats).toMatchObject({ repaired_dangling_calls: 0, dropped_orphan_results: 0 })
})

for (const format of ['v1', 'v2'] as const) {
  it('pairs interleaved tools with real results and completion times in OpenCode ' + format, () => {
    const { messages } = toOpenCode(encode(interleaved), { cwd: options.cwd, format })
    const expected = [['a', 6], ['b', 3], ['c', 5]] as const
    const tools = expected.map(([id, index]) => {
      const completed = Date.parse(interleaved[index]!.timestamp)
      const text = 'result ' + id.toUpperCase()
      return format === 'v1'
        ? { callID: id, state: { status: 'completed', output: text, time: { end: completed } } }
        : { id, state: { status: 'completed', content: [{ type: 'text', text }] }, time: { completed } }
    })
    expect(messages[1]).toMatchObject(format === 'v1' ? { parts: tools } : { content: tools })
  })
}

it('keeps a prompt with a tool result in place even when the same message ID recurs', () => {
  const text = encode([
    line(0, null, 'user', 'start'),
    line(1, 0, 'assistant', [ask('a')], 'same'),
    line(2, 1, 'user', [result('a', 'result A'), say('next request')]),
    line(3, 2, 'assistant', [ask('b')], 'same'),
    line(4, 3, 'user', [result('b', 'result B')]),
  ])
  const projection = toNativeRollout(text, options)
  expect(projection.turns).toBe(2)
  expect(select(projection.body, 'response_item')).toMatchObject([
    { role: 'user' }, { call_id: 'a' }, { call_id: 'a', output: 'result A' },
    { role: 'user', content: [{ text: 'next request' }] }, { call_id: 'b' }, { call_id: 'b', output: 'result B' },
  ])
})

it('keeps both streams and original instants including parallel output across UTC midnight', () => {
  const result = toNativeRollout(sample, options)
  expect(result).toMatchObject({
    relativePath: 'sessions/2024/02/29/rollout-2024-02-29T23-59-54-' + id + '.jsonl',
    id, title: 'Two rounds', turns: 2, tools: 2,
    created: '2024-02-29T23:59:54.000Z', updated: '2024-03-01T00:00:04.000Z',
  })
  expect(select(result.body, 'session_meta')[0]).toMatchObject({
    cli_version: options.cliVersion, cwd: options.cwd, source: 'cli', session_id: id, id, history_mode: 'legacy',
  })
  const events = select(result.body, 'event_msg')
  expect(events.filter(e => e.type === 'user_message').map(e => e.message)).toEqual(['检查两项\n[image]', 'second turn'])
  const starts = events.filter(e => e.type === 'task_started')
  expect(starts.map(e => e.turn_id)).toEqual(events.filter(e => e.type === 'task_complete').map(e => e.turn_id))
  expect(new Set(starts.map(e => e.turn_id)).size).toBe(2)
  const items = select(result.body, 'response_item')
  const calls = items.filter(e => e.type === 'function_call')
  expect(calls.map(e => e.call_id)).toEqual(items.filter(e => e.type === 'function_call_output').map(e => e.call_id))
  expect(JSON.parse(String(calls[0]?.arguments))).toEqual({ file_path: 'fixture.txt' })
  expect(result.body).not.toContain('discarded')
  expect(result.body).not.toContain('ccp:codex')
  expect(result.body).not.toContain('example.org')
  expect(result.body).toContain('<previous_reasoning>')
  const times = parseRecords(result.body).rows.filter(r => r.type === 'response_item').map(r => r.timestamp)
  expect(times).toEqual([2,4,5,6,7,8,9,11,12].map(i => (branches[i] as Obj).timestamp))
  expect(result.stats.inferredTimestamps).toBe(0)
})

it('also projects older history on request and uses explicit fallback times for undated logs', () => {
  expect(toNativeRollout(sample, { ...options, allHistory: true }).body).toContain('legacy')
  const linear = encode([{ type: 'user', message: { content: 'question' } },
    { type: 'assistant', message: { content: 'answer' } }])
  const result = toNativeRollout(linear + '{', { ...options, fallbackTime: '2023-02-03T10:00:00+08:00' })
  expect(result.created).toBe('2023-02-03T02:00:00.000Z')
  expect(result.body).toContain('answer')
  expect(result.stats).toMatchObject({ inferredTimestamps: 2, invalidRecords: 1 })
})

it('creates a chronological Claude chain and retains matching tools when the other client resumes', () => {
  const result = toNativeRollout(sample, options)
  const back = toNativeClaude(result.body, { cwd: options.cwd, title: result.title })
  const rows = parseRecords(back.body).rows.filter(row => row.message)
  expect(rows.map(row => row.timestamp)).toEqual([2,4,5,6,7,8,9,11,12].map(i => (branches[i] as Obj).timestamp))
  for (let i = 0; i < rows.length; i++) expect(rows[i]?.parentUuid).toBe(rows[i-1]?.uuid ?? null)
  const restored = loadClaudeJsonl(back.body)
  expect(restored.stats).toMatchObject({ repaired_dangling_calls: 0, dropped_orphan_results: 0 })
  expect(restored.messages.flatMap(m => m.content).filter(b => b.type === 'tool_result')).toHaveLength(2)
  expect(back.body).toContain('Two rounds')
  expect(back.body).not.toContain('ccp:codex:')
})

it('handles custom tool items, opaque reasoning and events-only histories without duplicating visible turns', () => {
  const text = jsonl([
    { type: 'event_msg', payload: { type: 'user_message', message: 'question' } },
    ...[
      { type: 'message', role: 'user', content: 'question' },
      { type: 'reasoning', encrypted_content: 'opaque' },
      { type: 'custom_tool_call', call_id: 'pair', name: 'patch', input: 'demo' },
      { type: 'custom_tool_call_output', call_id: 'pair', output: 'ok' },
      { type: 'future_extension' },
    ].map(payload => ({ type: 'response_item', payload })),
  ])
  const { body, stats } = toNativeClaude(text, options)
  expect(body.match(/question/g)).toHaveLength(1)
  expect(body).toContain('Encrypted reasoning retained')
  expect(body).not.toContain('opaque')
  expect(body).toContain('tool_result')
  expect(stats.unrepresented).toEqual(['future_extension'])
  expect(toNativeClaude(text.split('\n')[0]!, options).body).toContain('question')
})

it('restores raw CRLF/source bytes exactly and resists stale or damaged recovery files', () => {
  const source = Buffer.from(sample.replaceAll('\n', '\r\n'))
  const { body } = toNativeRollout(source.toString(), options)
  const raw = recoveryRecord(source, body)
  expect(recoverOriginal(raw, body)).toStrictEqual(source)
  expect(() => recoverOriginal(raw, body + '\n')).toThrow(/changed/)
  expect(() => recoverOriginal(JSON.stringify({ ...JSON.parse(raw), bytes: 'YWJj' }), body)).toThrow(/Damaged/)
})

it('refuses empty, assistant-only, unsafe identifiers and invalid configuration', () => {
  expect(() => toNativeRollout('', options)).toThrow(/resumable/)
  expect(() => toNativeRollout(encode([line(1, null, 'assistant', 'hello')]), options)).toThrow(/resumable/)
  expect(() => toNativeRollout(sample, { ...options, sessionId: '../' })).toThrow(/UUID/)
  expect(() => toNativeRollout(sample, { ...options, cliVersion: '' })).toThrow(/Missing/)
})
