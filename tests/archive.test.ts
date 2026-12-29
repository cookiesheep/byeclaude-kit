import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Script } from 'node:vm'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { planArchive, type ArchivePlan } from '../packages/bridge/src/archive.js'
import { zipFixture } from './archive-fixtures.js'

const virtualLink = vi.hoisted(() => ({ path: '' }))
vi.mock('node:fs', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, lstatSync(path: string) {
    const info = original.lstatSync(path)
    if (path === virtualLink.path) info.isSymbolicLink = () => true
    return info
  } }
})

let dir: string
beforeEach(() => {
  virtualLink.path = ''
  dir = mkdtempSync(join(tmpdir(), 'bye-archive-'))
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function save(name: string, body: Buffer | string | object) {
  const path = join(dir, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body))
  return path
}
function first(plan: ArchivePlan, type: 'conversations' | 'capsules') {
  return [...plan.files].find(([path]) => path.startsWith(type + '/'))?.[1] ?? ''
}
const testChat = {
  uuid: 'sample-thread', name: 'Print test', created_at: '2025-01-02T03:04:05.123456+00:00',
  chat_messages: [
    { uuid: 'ask', sender: 'human', text: 'I prefer concise replies.\nWe decided to print.\nNext: test.' },
    { uuid: 'reply', sender: 'assistant', parent_message_uuid: 'ask', text: 'stale legacy text', content: [
      { type: 'text', text: 'Printing' }, { type: 'thinking', thinking: 'Local note' },
      { type: 'tool_use', name: 'PDF', input: { pages: 8 } }, { type: 'tool_result', content: 'File created' },
      { type: 'other', text: 'Unfamiliar note' }, { type: 'injected_prompt_block', prompt: 'Hidden injection' },
    ] },
    { uuid: 'question', sender: 'human', text: 'Can we enlarge it?', parent_message_uuid: 'reply',
      attachments: [{ file_name: 'quote.txt', extracted_content: 'Quote fragment' }],
      files: [{ file_name: 'photo.jpg' }, { file_name: 'quote.txt' }] },
  ],
}

describe('offline archive', () => {
  test('one local export produces deterministic files, cited memory and a reviewable capsule without writes', () => {
    const file = save('conversations.json', [testChat])
    const plan = planArchive([file])
    expect([...plan.files]).toEqual([...planArchive([file]).files])
    expect(readdirSync(dir)).toEqual(['conversations.json'])
    expect(plan.stats).toEqual({ conversations: 1, messages: 3, capsules: 1, memories: 0, memoryChars: 0, duplicates: 0, missingParts: 0 })
    expect(plan.warnings).toContain('Unrecognized message blocks were preserved as local notes.')
    const text = first(plan, 'conversations')
    for (const part of ['Printing', 'Local note', 'pages', 'Quote fragment', 'photo', 'File created', 'Unfamiliar note', testChat.created_at]) {
      expect(text).toContain(part)
    }
    expect(text).not.toContain('stale legacy text')
    expect(text).not.toContain('Hidden injection')
    const capsule = first(plan, 'capsules')
    expect(capsule).toContain('Unanswered')
    expect(capsule).toContain('Can we enlarge it?')
    expect(capsule).toContain('## User decisions')
    expect(capsule).toContain('## User follow-ups')
    expect(capsule).not.toContain('Quote fragment')
    expect(capsule).not.toContain('Local note')
    expect(plan.files.get('MEMORY.md')).toContain('I prefer concise replies.')
    expect(plan.files.get('MEMORY.md')).toContain('(conversations/')
    expect([...plan.files.keys()].some(k => k.includes(testChat.name))).toBe(false)
  })

  test('multiple ZIPs with the same internal file name merge overlapping message ids, preserving edited versions', () => {
    const firstZip = save('a.zip', zipFixture([{ name: 'conversations.json', text: JSON.stringify([testChat]) }]))
    const revision = { ...testChat, updated_at: '2025-06-20T00:00:00Z', name: 'New title', chat_messages: [
      { ...testChat.chat_messages[2], text: 'Changed request', updated_at: '2025-06-20T00:00:00Z' },
      { uuid: 'final', sender: 'assistant', text: 'Changed reply', parent_message_uuid: 'question' },
    ] }
    const other = { uuid: 'second', status: 'completed', messages: [{ sender: 'human', text: 'Second chat' }] }
    const secondZip = save('b.zip', zipFixture([{ name: 'parts/conversations.json', text: JSON.stringify([revision, other]) }]))
    const plan = planArchive([secondZip, firstZip])
    expect(plan.stats).toMatchObject({ conversations: 2, duplicates: 1, messages: 6, capsules: 1 })
    expect(first(plan, 'conversations')).toContain('New title')
    expect(first(plan, 'conversations')).toContain('Can we enlarge it?')
    expect(first(plan, 'capsules')).toContain('Changed reply')
    expect(first(plan, 'capsules')).not.toContain('Can we enlarge it?')
  })

  test('folder import checks missing manifest parts without opening links or copying account metadata', () => {
    const manifest = save('manifest-example.json', { total_files: 3, data_files: [
      { filename: 'conversations-000.zip', export_url: 'https://invalid.example/private-link' },
      { filename: 'memories-000.zip' }, { filename: 'omitted.zip' },
    ] })
    expect(() => planArchive([manifest])).toThrow(/Download the ZIP parts/)
    save('conversations-000.zip', zipFixture([{ name: 'conversations.json', text: JSON.stringify([testChat]) },
      { name: 'users.json', text: 'not for inclusion' }, { name: 'login_history.json', text: 'invalid metadata' }]))
    save('memories-000.zip', zipFixture([{ name: 'memories/account.json', text: JSON.stringify({
      conversations_memory: 'Global note', memory_files: [{ path: '/style.md', content: 'Direct style' }],
      project_memories: { sample: 'Private project note' },
    }) }]))
    save('users.json', '{')
    const plan = planArchive([dir])
    expect(plan.stats).toMatchObject({ memories: 3, missingParts: 1 })
    expect(plan.warnings.join(' ')).toContain('manifest')
    expect([...plan.files.values()].join()).not.toMatch(/invalid\.example|not for inclusion|invalid metadata/)
    expect(plan.files.get('MEMORY.md')).toContain('Direct style')
    expect(plan.files.get('MEMORY.md')).toContain('Global note')
    expect(plan.files.get('MEMORY.md')).not.toContain('Private project note')
    expect(plan.files.get('index.html')).toContain('Private project note')
  })

  test('reads standalone memory ZIPs and plain text, counts code points, and deduplicates copies', () => {
    const file = save('memory.zip', zipFixture([{ name: 'profile.md', text: 'Hi✨' }, { name: 'topics/记忆.md', text: '🌟' }]))
    const copy = save('export.txt', 'Hi✨')
    const plan = planArchive([file, copy])
    expect(plan.stats).toMatchObject({ conversations: 0, memories: 2, duplicates: 1, memoryChars: 4 })
    expect(plan.files.get('MEMORY.md')).toContain('🌟')
    expect(plan.files.get('index.html')).toContain('Hi✨')
  })

  test('keeps exported project Markdown isolated and preserves standalone nested notes', () => {
    const file = save('memory.zip', zipFixture([
      { name: 'project/private.md', text: 'Project source' }, { name: 'topics/item.md', text: 'Account source' },
    ]))
    const plan = planArchive([file])
    expect(plan.stats.memories).toBe(2)
    expect(plan.files.get('MEMORY.md')).toContain('Account source')
    expect(plan.files.get('MEMORY.md')).not.toContain('Project source')
    expect(plan.files.get('index.html')).toContain('Project source')
  })

  test('reads legacy memory JSON arrays, an extracted memories folder and a renamed JSON export', () => {
    const m = save('memories.json', [{ conversations_memory: 'Personal note' }, { text: 'Older memory' }])
    const cards = save('memories/people/name.md', 'One note')
    const other = save('saved.json', { conversations: [testChat] })
    expect(planArchive([m, cards, other]).stats).toMatchObject({ conversations: 1, memories: 3 })
    expect(planArchive([join(dir, 'memories')]).stats.memories).toBe(1)
  })

  test('explicit selected leaf wins over time order, edits and other branches remain in the local archive', () => {
    const rows = [
      { uuid: 'new', sender: 'assistant', text: 'Not selected', parent_message_uuid: 'q', created_at: '2025-01-20T00:00:00Z' },
      { uuid: 'q', sender: 'human', text: 'Question', parent_message_uuid: '00000000-0000-4000-8000-000000000000' },
      { uuid: 'selected', sender: 'assistant', text: 'Selected reply', parent_message_uuid: 'q', created_at: '2025-01-19T00:00:00Z' },
    ]
    const file = save('conversations.json', [{ chat_messages: rows, current_leaf_message_uuid: 'selected' }])
    const result = planArchive([file])
    expect(first(result, 'capsules')).toContain('Selected reply')
    expect(first(result, 'capsules')).not.toContain('Not selected')
    expect(first(result, 'conversations')).toMatch(/Selected reply[\s\S]*Alternate messages[\s\S]*Not selected/)
    const without = save('legacy.json', [{ chat_messages: rows }])
    const automatic = planArchive([without])
    expect(first(automatic, 'capsules')).toContain('Not selected')
    expect(automatic.warnings.join(' ')).toContain('recent')
  })

  test('cuts cyclic or broken parents, archives empty threads, and generates no closed or empty capsules', () => {
    const result = planArchive([save('conversations.json', [
      { uuid: 'x', messages: [{ id: 'a', parent_id: 'a', sender: 'human', text: 'A' }] },
      { uuid: 'y', messages: [{ id: 'b', parent_id: 'missing', sender: 'human', text: 'B' }] },
      { uuid: 'closed', status: 'closed', messages: [{ sender: 'human', text: 'Archived' }] },
      { uuid: 'empty', messages: [] },
    ])])
    expect(result.stats).toMatchObject({ conversations: 4, messages: 3, capsules: 2 })
    expect(result.warnings.join(' ')).toMatch(/cycle/)
    expect(result.warnings.join(' ')).toMatch(/earlier message/)
  })

  test.each(['SERVICE_API_KEY', 'DB_PASSWORD', 'TOKEN', 'PROVIDER_SECRET', 'accessToken'])(
    'keeps raw %s assignments only in the private originals', key => {
      const value = 'private-fixture-value'
      const text = key + '=' + value
      const plan = planArchive([
        save('conversations.json', [{ messages: [{ role: 'user', text: 'I prefer ' + text + '\nNext ' + text }] }]),
        save('memory.txt', text),
      ])
      expect(first(plan, 'conversations')).toContain(value)
      expect(first(plan, 'capsules')).not.toContain(value)
      expect(plan.files.get('MEMORY.md')).not.toContain(value)
      expect([...plan.files].some(([p, data]) => p.startsWith('memories/') && data.includes(value))).toBe(true)
    })
  test('capsules are bounded and exclude likely credentials, assistant preferences and user code examples', () => {
    const file = save('conversations.json', [{ messages: [
      { role: 'user', text: 'I prefer password: none\n~~~\nI prefer hidden\n~~~' },
      { role: 'assistant', text: 'I prefer everything' },
      { role: 'user', text: '请始终保留注释。\n' + '🌿'.repeat(3000) },
    ] }])
    const plan = planArchive([file], { capsuleChars: 1024 })
    const data = first(plan, 'capsules')
    expect(data.length).toBeLessThanOrEqual(1024)
    expect(data).not.toContain('password')
    expect(Buffer.from(data).toString()).toBe(data)
    expect(plan.files.get('MEMORY.md')).not.toContain('I prefer')
    expect(plan.files.get('MEMORY.md')).toContain('请始终保留注释。')
    expect(() => planArchive([file], { capsuleChars: 1 })).toThrow(/length/)
  })

  test('embedded transcript cannot close a script, request a remote image or change the executable script hash', () => {
    const attack = '</script><img src="https://invalid.example"><script>document.body.remove()</script>\u2028'
    const file = save('conversations.json', [{ name: attack, messages: [{ role: 'user', text: attack + '\r![x](https://invalid.example)' }] }])
    const plan = planArchive([file])
    const html = plan.files.get('index.html')!
    expect(html).toContain("connect-src 'none'")
    expect(html).not.toMatch(/<img|<script>document\.body|unsafe-inline|innerHTML|eval\(/)
    expect(html.match(/<\/script>/g)).toHaveLength(2)
    const embedded = JSON.parse(html.match(/id="archive">(.+?)<\/script>/s)![1]!)
    expect(embedded.chats[0].messages[0].text).toContain(attack)
    const script = html.match(/<script>([\s\S]+?)<\/script>/)![1]!
    expect(() => new Script(script)).not.toThrow()
    const css = html.match(/<style>([\s\S]+?)<\/style>/)![1]!
    for (const text of [script, css]) expect(html).toContain('sha256-' + createHash('sha256').update(text).digest('base64'))
    expect(first(plan, 'conversations')).toContain('\n    ![x](')
  })

  test('handles a large array with quotes, escaped delimiters, Unicode and nested data', () => {
    const filler = '\\"},]🟠['.repeat(400_000)
    const doc = JSON.stringify([{ messages: [{ role: 'user', text: 'First' }], metadata: { filler } }, testChat])
    expect(Buffer.byteLength(doc)).toBeGreaterThan(4 * 1024 * 1024)
    const file = save('conversations.json', '\ufeff\n ' + doc + '\r\n')
    expect(planArchive([file]).stats.conversations).toBe(2)
    const corrupt = save('broken.json', doc.slice(0, -1))
    expect(() => planArchive([corrupt])).toThrow(/truncated/)
  })

  test('invalid inputs fail without echoing source text or paths', () => {
    const malformed = save('bad.json', '{"private":unquoted}')
    expect(() => planArchive([malformed])).toThrow(/^Invalid JSON in the local export\./)
    expect(() => planArchive([save('doc.json', Buffer.from([0xff]))])).toThrow(/UTF-8/)
    expect(() => planArchive([save('users.json', [{ name: 'user', email_address: 'private' }])])).toThrow(/No Claude/)
    expect(() => planArchive([join(dir, 'missing.zip')])).toThrow(/^Cannot read a local export file\./)
    expect(() => planArchive([save('bad.zip', zipFixture([{ name: '../cross', text: 'x' }]))])).toThrow(/unsafe path/)
  })

  test('directory junctions and symbolic links are skipped without traversing them', () => {
    const exported = join(dir, 'export')
    save('export/conversations.json', [testChat])
    save('outside/memory.md', 'outside content')
    const link = join(exported, 'memory')
    try {
      symlinkSync(join(dir, 'outside'), link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      // Some restricted Windows processes cannot create a junction. Exercise
      // the same rejection branch with an explicit fixture in that case.
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      save('export/memory/blocked.md', 'unreachable')
      virtualLink.path = link
    }
    const plan = planArchive([exported])
    expect(plan.stats.memories).toBe(0)
    expect(plan.warnings.join(' ')).toMatch(/symbolic link/)
    expect(() => planArchive([link])).toThrow(/symbolic links/)
  })
})
