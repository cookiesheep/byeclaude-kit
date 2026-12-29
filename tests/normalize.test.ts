import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ALLOWED_IMAGE_MIMES, CLAUDE_NOT_SENT_TYPES, CODEX_SIG_PREFIX, MAX_SIG_ENC_BYTES, MAX_SIG_ID_BYTES,
  MAX_SIG_META_BYTES, ToolIdMapper, decodeCodexReasoningSignature, encodeCodexReasoningSignature,
  extractClaudeActiveChain, flattenSystemText, loadClaudeJsonl, loadClaudeRows, normalizeStrictJsonSchema,
  parseImageUrlToClaudeBlock, pythonDumps, pythonStr, pythonTrim, repairAndNormalizeMessages, sanitizeReadArgs, sourceOf,
  stripToolSchemaPatterns, trackSource, validatedImageDataUrl, wrapReasoning, type Obj,
} from '../packages/bridge/src/normalize.js'

const call = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: {} })
const result = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: id })
const text = (s: string) => ({ type: 'text', text: s })
const row = (uuid: string, parentUuid: string | null, type: string, content: unknown, id?: string): Obj =>
  ({ uuid, parentUuid, type, message: { id, content } })

const transcript: Obj[] = [
  row('before', null, 'user', 'prior'),
  { uuid: 'compact', type: 'system', parentUuid: 'before', subtype: 'compact_boundary' },
  row('root', 'compact', 'user', 'start'),
  row('call-1', 'root', 'assistant', [call('one')], 'batch'),
  row('reply-1', 'call-1', 'user', [result('one')]),
  row('ignored', 'call-1', 'user', [result('one')]),
  row('call-2', 'call-1', 'assistant', [call('two')], 'batch'),
  row('call-3', 'call-2', 'assistant', [call('three')], 'batch'),
  row('reply-3', 'call-3', 'user', [result('three')]),
  row('reply-2', 'call-2', 'user', [result('two')]),
  row('done', 'reply-2', 'assistant', 'end', 'finished'),
  { ...row('side', 'root', 'assistant', 'skip', 'batch'), isSidechain: true },
  ...Array.from(CLAUDE_NOT_SENT_TYPES, type => ({ type })),
].map((r, i) => ({ ...r, timestamp: new Date(i * 1000).toISOString() }))

const malformed: Obj[] = [
  { role: 'system', content: 'skip' },
  { role: 'user', content: [result('orphan')] },
  { role: 'assistant', content: [null, call('one')] },
  { role: 'assistant', content: [call('two'), text('other')] },
  { role: 'user', content: 'more' },
  { role: 'user', content: [result('two'), result('two'), result('stray')] },
  { role: 'assistant', content: [call('three')] },
  { role: 'user', content: [] },
]

describe('Claude active branch and provenance', () => {
  it('anchors recovered results after the last streamed sibling and counts each missing result once', () => {
    const [chain, stats] = extractClaudeActiveChain(transcript)
    expect(chain.map(r => r.uuid)).toEqual([
      'compact', 'root', 'call-1', 'call-2', 'call-3', 'reply-1', 'reply-3', 'reply-2', 'done',
    ])
    expect(stats).toEqual({
      total_rows: transcript.length, skipped_sidechain_or_internal: 10, siblings_added: 1, parallel_results_added: 2,
    })
    const all = extractClaudeActiveChain(transcript, true)[0]
    expect(all[0]?.uuid).toBe('before')
    expect(all.slice(1)).toEqual(chain)
  })

  it('keeps timestamps attached to the individual blocks after compaction, reordering and merging', () => {
    const raw = ['not-json', '42', '', '[]', ...transcript.map(r => JSON.stringify(r)), '{"unfinished"'].join('\r\n')
    const conv = loadClaudeJsonl(raw)
    expect(conv.messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(conv.stats).toMatchObject({ total_rows: transcript.length, merged_same_role: 2, canonical_messages: 4 })
    expect(conv.messages[1]?.content.map(c => sourceOf(c)?.messageId)).toEqual(['batch', 'batch', 'batch'])
    const replies = conv.messages[2]!
    expect(sourceOf(replies)?.uuid).toBe('reply-1')
    expect(replies.content.map(c => c.tool_use_id)).toEqual(['one', 'three', 'two'])
    expect(replies.content.map(c => sourceOf(c)?.timestamp)).toEqual([4, 8, 9].map(i => transcript[i]?.timestamp))
    expect(JSON.stringify(conv)).not.toContain('timestamp')
    expect(JSON.stringify(conv)).not.toContain('parentUuid')
    expect(loadClaudeRows(transcript, { allHistory: true }).messages[0]?.content).toEqual([text('prior'), text('start')])
  })

  it('terminates cycles and ignores unrelated leaves, metadata and empty inputs', () => {
    const loop = [row('a', 'b', 'user', 'a'), row('b', 'a', 'assistant', 'b'), { type: 'metadata' }]
    expect(extractClaudeActiveChain(loop)[0]).toEqual(loop.slice(0, 2))
    expect(extractClaudeActiveChain([{ type: 'metadata' }])[0]).toEqual([])
    expect(loadClaudeJsonl('')).toMatchObject({ messages: [], stats: { total_rows: 0 } })
    expect(loadClaudeRows([{ ...loop[0], isSidechain: true }]).messages).toEqual([])
  })

  it('requires explicit linear fallback for unlinked exports, respecting compaction', () => {
    const rows = [
      row('old', null, 'user', 'old'), { type: 'system', subtype: 'compact_boundary' },
      row('q', null, 'user', 'q'), row('a', null, 'assistant', 'a'),
    ]
    expect(loadClaudeRows(rows).messages.map(m => m.content)).toEqual([[text('a')]])
    expect(loadClaudeRows(rows, { linearFallback: true }).messages.map(m => m.content)).toEqual([[text('q')], [text('a')]])
    expect(loadClaudeRows(rows, { linearFallback: true, allHistory: true }).messages[0]?.content)
      .toEqual([text('old'), text('q')])
  })

  it('uses a separate source for each occurrence even if a caller reuses block objects', () => {
    const same = text('x')
    const rows = [row('a', null, 'user', [same]), row('b', 'a', 'user', [same])]
    const conv = loadClaudeRows(rows)
    expect(conv.messages[0]?.content.map(c => sourceOf(c)?.uuid)).toEqual(['a', 'b'])
    expect(sourceOf(same)).toBeUndefined()
  })
})

describe('repair and normalization', () => {
  it('removes duplicates and orphans, puts results first, and marks missing calls as unavailable', () => {
    const original = structuredClone(malformed)
    const [messages, stats] = repairAndNormalizeMessages(malformed)
    expect(stats).toEqual({
      merged_same_role: 2, dropped_orphan_results: 3, repaired_dangling_calls: 2, dropped_empty_messages: 2,
    })
    expect(messages.map(m => m.role)).toEqual(['assistant', 'user', 'assistant', 'user'])
    expect(messages[1]?.content).toEqual([
      result('two'),
      { type: 'tool_result', tool_use_id: 'one', content: '[migrated: tool result unavailable]', is_error: true },
      text('more'),
    ])
    expect(messages[3]?.content[0]).toMatchObject({ tool_use_id: 'three', is_error: true })
    expect(malformed).toEqual(original)
  })

  it('can drop dangling calls, including an entire last assistant turn', () => {
    const [messages, stats] = repairAndNormalizeMessages(malformed, true)
    expect(messages).toEqual([
      { role: 'assistant', content: [call('two'), text('other')] },
      { role: 'user', content: [result('two'), text('more')] },
    ])
    expect(stats.repaired_dangling_calls).toBe(2)
  })

  it('propagates message-level provenance to strings and uses call time for synthetic placeholders', () => {
    const [messages] = repairAndNormalizeMessages([
      trackSource({ role: 'user', content: 'question' }, { uuid: 'q' }),
      trackSource({ role: 'assistant', content: [call('missing')] }, { uuid: 'a', timestamp: 'source-time' }),
    ])
    expect(sourceOf(messages[0]!.content[0]!)).toEqual({ uuid: 'q' })
    expect(sourceOf(messages[2]!.content[0]!)).toEqual({ uuid: 'a', timestamp: 'source-time', synthetic: true })
  })
})

const ids = ['a', ' a ', 'a.b', 'a.b ', '___', ' ', '', '!', 'a-b', 'a.b/😊c', '💡', 'a'.repeat(100), 'a.b']
const schema = {
  pattern: 'constraint', properties: { pattern: { pattern: 'constraint', type: 'string' } },
  $defs: { field: { items: [{ pattern: 'constraint' }, { type: 'number' }] } },
  patternProperties: { '^x': { allOf: [{ pattern: 'constraint' }] } },
  dependencies: { key: ['literal'], other: { properties: { child: { pattern: 'constraint' } } } },
  examples: [{ pattern: 'literal' }], default: { pattern: 'literal' }, if: { not: { pattern: 'constraint' } },
}
const mixed = {
  id: 'item/混合', encrypted_content: 'opaque:payload',
  meta: { status: 'completed', summary: [{ type: 'summary_text', text: '🚀\n' }], extra: [false, null, 1.5, 1e-7] },
}
const malformedSignatures = [
  '', 'private', CODEX_SIG_PREFIX, CODEX_SIG_PREFIX + ':value', CODEX_SIG_PREFIX + '_w:value',
  CODEX_SIG_PREFIX + 'YQ:', CODEX_SIG_PREFIX + 'QQ.W10:value', CODEX_SIG_PREFIX + 'QQ.!!!!!!:value',
  CODEX_SIG_PREFIX + 'X:value', CODEX_SIG_PREFIX + 'QQ.:value', CODEX_SIG_PREFIX + 'QQ._w:value',
]

describe('portable replay, schema and tool primitives', () => {
  it('keeps stable tool ids and resolves collisions including IDs with the same trimmed base', () => {
    const mapper = new ToolIdMapper()
    const mapped = ids.map(id => mapper.mapId(id))
    expect(mapped.slice(0, 5)).toEqual(['a', 'toolu_a_ca978112', 'toolu_a_b_2e7336dc', 'toolu_a_b_2e7336dc_1', '___'])
    expect(mapped.at(-1)).toBe(mapped[2])
    expect(mapped[9]).toBe('toolu_a_b__c_e9a4dcdc')
    expect(new Set(mapped).size).toBe(new Set(ids).size)
    expect(mapped.every(id => /^[A-Za-z0-9_-]{1,64}$/.test(id))).toBe(true)
  })

  it('handles malformed JSON IDs without coercing an untrusted toString field', () => {
    const badId = { toString: 'field', parts: [true, null, 'a\nb', "it's", '😀'] }
    expect(pythonStr(badId)).toBe("{'toString': 'field', 'parts': [True, None, 'a\\nb', \"it's\", '😀']}")
    expect(pythonTrim('\u001e\u0085x\u00a0\u001f')).toBe('x')
    expect(pythonTrim('\ufeffx')).toBe('\ufeffx')
    const [messages, stats] = repairAndNormalizeMessages([
      { role: 'assistant', content: [{ type: 'tool_use', id: badId }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: structuredClone(badId) }] },
    ])
    expect(stats.repaired_dangling_calls).toBe(0)
    expect(messages[1]?.content[0]?.tool_use_id).toEqual(badId)
  })

  it('round-trips replay signatures at byte limits and preserves mixed metadata and opaque payloads', () => {
    const encoded = encodeCodexReasoningSignature(mixed)
    expect(encoded).toMatch(/^ccp:codex:v1:[\w-]+\.[\w-]+:opaque:payload$/)
    expect(decodeCodexReasoningSignature(encoded)).toEqual(mixed)
    const id = '🔤'.repeat(MAX_SIG_ID_BYTES / 4)
    const longest = { ...mixed, id }
    expect(decodeCodexReasoningSignature(encodeCodexReasoningSignature(longest))).toEqual(longest)
    expect(encodeCodexReasoningSignature({ ...mixed, id: id + 'a' })).toBeNull()
    const meta = { a: 'x'.repeat(MAX_SIG_META_BYTES - 8) }
    expect(decodeCodexReasoningSignature(encodeCodexReasoningSignature({ ...mixed, meta }))?.meta).toEqual(meta)
    expect(encodeCodexReasoningSignature({ ...mixed, meta: { a: meta.a + 'x' } })).toBeNull()
    expect(encodeCodexReasoningSignature({ ...mixed, encrypted_content: 'a'.repeat(MAX_SIG_ENC_BYTES + 1) })).toBeNull()
  })

  it('rejects invalid UTF-8, incomplete headers, missing payloads and non-object metadata', () => {
    for (const signature of [undefined, null, false, ...malformedSignatures]) {
      expect(decodeCodexReasoningSignature(signature)).toBeNull()
    }
    expect(decodeCodexReasoningSignature(CODEX_SIG_PREFIX + 'YQ:v')).toEqual({ id: 'a', encrypted_content: 'v', meta: {} })
    expect(wrapReasoning('line\nbreak')).toBe('<previous_reasoning>\nline\nbreak\n</previous_reasoning>')
  })

  it('re-encodes image data, accepting only known MIME types and strict base64', () => {
    for (const mime of ALLOWED_IMAGE_MIMES) {
      expect(validatedImageDataUrl(mime, ' Y\tR\n')).toBe('data:' + mime + ';base64,YQ==')
    }
    for (const data of ['', '  ', 'A', 'AQID=', 'AAAA====', 'A!b', 'AA__', 'AB==ZZ', 'AB==\uFEFF']) {
      expect(validatedImageDataUrl('image/png', data)).toBeNull()
    }
    expect(validatedImageDataUrl('image/svg+xml', 'YQ==')).toBeNull()
    expect(parseImageUrlToClaudeBlock('data:IMAGE/PNG;name=x;base64,Y Q==')).toEqual({
      type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' },
    })
    expect(parseImageUrlToClaudeBlock('https://example.invalid/img')).toMatchObject({ source: { type: 'url' } })
    expect(parseImageUrlToClaudeBlock('file:///img')).toBeNull()
    expect(parseImageUrlToClaudeBlock('data:text/html;base64,YQ==')).toBeNull()
  })

  it('removes billing metadata, replays stable JSON spacing and never strips literal patterns', () => {
    expect(flattenSystemText(' x-anthropic-billing-header: synthetic')).toBeNull()
    expect(flattenSystemText(['abc', { text: 'x-anthropic-billing-header: synthetic' }, { text: 'def' }])).toBe('abc\n\ndef')
    expect(pythonDumps({ s: '😀, : \n', array: [true, 0.00001, null] })).toBe('{"s": "😀, : \\n", "array": [true, 1e-05, null]}')
    expect(stripToolSchemaPatterns(schema)).toEqual({
      properties: { pattern: { type: 'string' } },
      $defs: { field: { items: [{}, { type: 'number' }] } },
      patternProperties: { '^x': { allOf: [{}] } },
      dependencies: { key: ['literal'], other: { properties: { child: {} } } },
      examples: [{ pattern: 'literal' }], default: { pattern: 'literal' }, if: { not: {} },
    })
    expect(normalizeStrictJsonSchema(schema)).toMatchObject({
      required: ['pattern'], dependencies: { other: { required: ['child'] } },
    })
    const enemy = JSON.parse('{"properties":{"__proto__":{"pattern":"x","type":"string"}}}')
    expect(JSON.stringify(stripToolSchemaPatterns(enemy))).toBe('{"properties":{"__proto__":{"type":"string"}}}')
  })

  it('cleans only invalid Read arguments and leaves input objects untouched', () => {
    const input = { pages: '', offset: 1_000_000, limit: 30 }
    expect(sanitizeReadArgs('Read', input)).toEqual({ limit: 30 })
    expect(sanitizeReadArgs('Other', input)).toBe(input)
    for (const offset of [true, '1000000', 999999, 1_000_000.5, -1]) {
      expect(sanitizeReadArgs('Read', { offset, pages: '1-2' })).toEqual({ offset, pages: '1-2' })
    }
    expect(input).toEqual({ pages: '', offset: 1_000_000, limit: 30 })
  })
})

// The private reference can be exercised locally. Public CI always runs the assertions above.
if (existsSync('docs/jsonl_bridge.py')) {
  it('matches the local Python reference for synthetic normalization and transport primitives', () => {
    const traces = Array.from({ length: transcript.length + 1 }, (_, n) => transcript.slice(0, n))
    const repairs = Array.from({ length: malformed.length + 1 }, (_, n) => malformed.slice(n))
    const replays = [mixed, { id: 'x'.repeat(MAX_SIG_ID_BYTES), encrypted_content: 'y', meta: {} },
      { ...mixed, id: '😃'.repeat(MAX_SIG_ID_BYTES / 4 + 1) }]
    const images = [' Y\tR\n', 'YQ=', 'AQID', '', 'A', 'ABC===', 'AB__', 'A!\n', 'QZ4=', 'AA==XX']
    const read = [{ offset: 1_000_000, pages: '' }, { offset: 999999, pages: '1' }, { offset: true }, ['a']]
    const input = { traces, repairs, ids, schema, replays, signatures: malformedSignatures, images, read }
    const code = [
      'import json, pathlib, runpy, sys',
      'r = runpy.run_path(str(pathlib.Path("docs") / "jsonl_bridge.py"))',
      'data = json.load(sys.stdin)',
      'mapper = r["ToolIdMapper"]()',
      'enc = [r["encode_codex_reasoning_signature"](r["CodexReasoningReplay"](**x)) for x in data["replays"]]',
      'dec = [r["decode_codex_reasoning_signature"](x) for x in data["signatures"] + enc]',
      'print(json.dumps({',
      '  "chains": [r["_extract_claude_active_chain"](t,b) for t in data["traces"] for b in [True,False]],',
      '  "repairs": [r["repair_and_normalize_messages"](t,drop_dangling_tool_use=b) for t in data["repairs"] for b in [True,False]],',
      '  "ids": [mapper.map_id(x) for x in data["ids"]],',
      '  "clean": r["strip_tool_schema_patterns"](data["schema"]),',
      '  "strict": r["normalize_strict_json_schema"](data["schema"]),',
      '  "enc": enc, "dec": [vars(x) if x else None for x in dec],',
      '  "images": [r["validated_image_data_url"]("image/png",x) for x in data["images"]],',
      '  "read": [r["sanitize_read_args"]("Read",x) for x in data["read"]]',
      '}))',
    ].join('\n')
    const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
    const reference = spawnSync(python, ['-IB', '-X', 'utf8', '-c', code], {
      input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    })
    expect(reference.status, 'The private reference must run successfully when present').toBe(0)
    const mapper = new ToolIdMapper()
    const enc = replays.map(encodeCodexReasoningSignature)
    const actual = {
      chains: traces.flatMap(t => [true, false].map(b => extractClaudeActiveChain(t, b))),
      repairs: repairs.flatMap(t => [true, false].map(b => repairAndNormalizeMessages(t, b))),
      ids: ids.map(id => mapper.mapId(id)), clean: stripToolSchemaPatterns(schema), strict: normalizeStrictJsonSchema(schema),
      enc, dec: [...malformedSignatures, ...enc].map(decodeCodexReasoningSignature),
      images: images.map(i => validatedImageDataUrl('image/png', i)), read: read.map(i => sanitizeReadArgs('Read', i)),
    }
    expect(JSON.parse(JSON.stringify(actual))).toStrictEqual(JSON.parse(reference.stdout))
  })
}
