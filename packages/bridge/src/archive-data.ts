import { createHash } from 'node:crypto'
import { archiveSources } from './archive-input.js'

type Obj = Record<string, unknown>
type Speaker = 'You' | 'Claude' | 'Other'
export interface ArchiveMessage {
  speaker: Speaker
  text: string
  time: string
  details: Array<{ label: string; text: string }>
}

interface Node extends ArchiveMessage {
  id: string
  parent: string
  declaredRoot: boolean
  revised: string
}

interface Thread {
  id: string
  title: string
  summary: string
  time: string
  current: string
  state: string
  nodes: Map<string, Node>
  revisions: Node[]
}

export interface ArchiveThread {
  id: string
  title: string
  time: string
  summary: string
  messages: ArchiveMessage[]
  alternate: ArchiveMessage[]
  status: 'Unanswered' | 'Closed' | 'Open' | 'Unknown' | 'Empty'
}

export interface ArchiveMemory {
  id: string
  title: string
  time: string
  content: string
  project: boolean
}

const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {}
const items = (v: unknown): unknown[] => Array.isArray(v) ? v : []
const str = (v: unknown) => typeof v === 'string' ? v : ''
const digest = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 24)
const ident = (v: unknown) => typeof v === 'number' ? String(v) : str(v)
const date = (v: unknown) => /^\d{4}-\d\d-\d\d(?:T|\s)/.test(str(v)) && Number.isFinite(Date.parse(str(v))) ? str(v) : ''
const when = (v: string) => v ? Date.parse(v) : -Infinity
const latest = (a: string, b: string) => when(a) > when(b) ? a : b
const short = (v: string) => v.replaceAll(/\s+/gu, ' ').trim().slice(0, 128)
const leafName = (v: unknown) => short(str(v).split(/[\\/]/).pop() ?? '')
const parentRoot = /^00000000-0000-(?:0000|4000)-(?:0000|8000)-000000000000$/
function readable(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) }
  catch { throw new Error('Export content exceeds the supported nesting depth.') }
}

function parseNode(v: unknown, index: number, warnings: Set<string>): Node {
  const raw = object(v)
  const speaker = str(raw.sender || raw.role).toLowerCase()
  const time = date(raw.created_at) || date(raw.timestamp)
  const details: ArchiveMessage['details'] = []
  const note = (label: string, text: string) => { if (text) details.push({ label, text }) }
  const prose: string[] = []
  const content = raw.content
  for (const item of items(content)) {
    const block = object(item)
    const kind = str(block.type)
    if (typeof item === 'string') prose.push(item)
    else if (kind === 'text' || kind === 'voice_note' || (!kind && block.text)) {
      if (str(block.text)) prose.push(str(block.text))
      for (const cite of items(block.citations)) {
        const c = object(cite)
        note('Citation', str(object(c.details).url) || str(c.url))
      }
    } else if (kind === 'thinking') {
      note('Thinking summary', items(block.summaries).map(s => str(object(s).summary)).filter(Boolean).join('\n'))
      note('Thinking', str(block.thinking))
    } else if (kind === 'tool_use') {
      note('Tool call · ' + (short(str(block.name)) || 'unnamed'), readable(block.input) || str(block.message) || '[no input]')
    } else if (kind === 'tool_result') {
      note(block.is_error ? 'Tool error' : 'Tool result', readable(block.content ?? block.structured_content) || '[no output]')
    } else if (kind === 'image' || kind === 'document') {
      note('Attachment reference', leafName(block.file_name) || kind + ' · no original file')
    } else if (!['redacted_thinking', 'injected_prompt_block', 'token_budget'].includes(kind)) {
      warnings.add('Unrecognized message blocks were preserved as local notes.')
      note('Other content', readable(item))
    }
  }
  const attached = new Set<string>()
  for (const ref of [...items(raw.attachments), ...items(object(content).attachments)]) {
    const a = object(ref)
    const name = leafName(a.file_name || a.name)
    if (name) attached.add(name)
    note('Extracted text' + (name ? ' · ' + name : ''), str(a.extracted_content) || str(a.text) || '[no text supplied]')
  }
  for (const file of items(raw.files)) {
    const name = leafName(object(file).file_name || object(file).name)
    if (!attached.has(name)) note('File reference', (name || 'Unnamed file') + ' · original not in export')
  }
  const text = prose.join('\n') || str(raw.text) || str(content) || str(object(content).content) || str(v)
  if (!text && !details.length) warnings.add('A message had no recoverable text or exported attachment details.')
  const parent = ident(raw.parent_message_uuid ?? raw.parent_uuid ?? raw.parent_id)
  return {
    speaker: ['human', 'user'].includes(speaker) ? 'You' : ['assistant', 'claude'].includes(speaker) ? 'Claude' : 'Other',
    text, time, details,
    revised: date(raw.updated_at) || time,
    id: ident(raw.uuid ?? raw.id) || 'derived-' + digest(index + '\n' + time + '\n' + speaker + '\n' + text),
    parent: parentRoot.test(parent) ? '' : parent,
    declaredRoot: parentRoot.test(parent),
  }
}

function mergeChat(raw: Obj, threads: Map<string, Thread>, warnings: Set<string>) {
  const values = items(raw.chat_messages ?? raw.messages)
  const id = digest(ident(raw.uuid ?? raw.id ?? raw.conversation_uuid) || readable(raw))
  const existing = threads.get(id)
  const thread: Thread = existing ?? {
    id, title: '', summary: '', time: '', current: '', state: '', nodes: new Map(), revisions: [],
  }
  let updated = date(raw.updated_at) || date(raw.created_at)
  for (const [index, value] of values.entries()) {
    const node = parseNode(value, index, warnings)
    updated = latest(updated, node.revised)
    const old = thread.nodes.get(node.id)
    if (old) {
      if (old.text === node.text && old.parent === node.parent && old.speaker === node.speaker &&
          readable(old.details) === readable(node.details)) continue
      warnings.add('Different versions of a message were found. Previous versions are available under alternate messages.')
      const keepOld = when(old.revised) > when(node.revised)
      thread.revisions.push(keepOld ? node : old)
      if (keepOld) continue
    }
    thread.nodes.set(node.id, node)
  }
  if (!existing || when(updated) >= when(thread.time)) {
    thread.title = str(raw.name).trim() || str(raw.title).trim() || thread.title
    thread.summary = str(raw.summary).trim() || thread.summary
    thread.current = ident(raw.current_leaf_message_uuid ?? raw.current_leaf_message_id)
    thread.state = raw.is_completed === true ? 'completed' : str(raw.status || raw.state).toLowerCase()
    thread.time = updated
  }
  threads.set(id, thread)
  return existing !== undefined
}

function toThread(thread: Thread, warnings: Set<string>): ArchiveThread {
  const nodes = [...thread.nodes.values()]
  const parents = new Set(nodes.map(n => n.parent).filter(Boolean))
  const branched = parents.size > 0 || (nodes.length > 1 && nodes.every(n => n.declaredRoot))
  let active = nodes
  const alternate = [...thread.revisions]
  if (branched || thread.current) {
    let leaf = thread.nodes.get(thread.current)
    if (!leaf && thread.current) warnings.add('A selected branch was missing. The most recent available branch is shown.')
    if (branched) {
      const leaves = nodes.filter(n => !parents.has(n.id))
      if (!leaf) {
        if (leaves.length > 1) warnings.add('Branches without a saved selection use the most recent available leaf.')
        for (const node of leaves.length ? leaves : nodes) {
          if (!leaf || when(node.time) >= when(leaf.time)) leaf = node
        }
      }
      const chain: Node[] = []
      const seen = new Set<string>()
      while (leaf) {
        if (seen.has(leaf.id)) {
          warnings.add('A cycle in a message chain was cut. Review the transcript before continuing.')
          break
        }
        seen.add(leaf.id)
        chain.push(leaf)
        if (!leaf.parent) break
        leaf = thread.nodes.get(leaf.parent)
        if (!leaf) warnings.add('An earlier message is missing. The continuation uses only the connected branch.')
      }
      active = chain.reverse()
      for (const node of nodes) if (!seen.has(node.id)) alternate.push(node)
    } else if (leaf) {
      active = nodes.slice(0, nodes.indexOf(leaf) + 1)
      for (const node of nodes.slice(active.length)) alternate.push(node)
    }
  }
  const last = active.at(-1)
  const status = !last ? 'Empty'
    : ['done', 'closed', 'completed', 'finished'].includes(thread.state) ? 'Closed'
      : last.speaker === 'You' ? 'Unanswered'
        : ['draft', 'pending', 'in_progress', 'open', 'streaming', 'interrupted'].includes(thread.state) ? 'Open'
          : 'Unknown'
  const publicNode = ({ speaker, text, time, details }: Node): ArchiveMessage => ({ speaker, text, time, details })
  const prompt = active.find(node => node.speaker === 'You' && node.text.trim())
  return {
    id: thread.id, time: thread.time, title: thread.title || short(prompt?.text ?? '') || 'Untitled conversation',
    status, summary: thread.summary, messages: active.map(publicNode), alternate: alternate.map(publicNode),
  }
}

export function parseArchive(paths: readonly string[]) {
  const warnings = new Set<string>()
  const threads = new Map<string, Thread>()
  const notes = new Map<string, ArchiveMemory>()
  const requested = new Set<string>()
  const supplied = new Set<string>()
  let duplicates = 0
  let expected = 0
  let messages = 0
  let hasManifest = false
  function addNote(value: unknown, title: string, updated?: unknown, project = false) {
    const content = str(value)
    if (!content.trim()) return
    const id = digest((project ? title : 'global') + '\n' + content)
    if (notes.has(id)) { duplicates++; return }
    notes.set(id, { id, content, title, project, time: date(updated) })
  }
  function memory(value: unknown, label: string, project = false) {
    const raw = object(value)
    if (typeof value === 'string') addNote(value, label, undefined, project)
    else {
      addNote(raw.conversations_memory, 'Account memory', raw.updated_at)
      addNote(raw.memory || raw.text || raw.content, leafName(raw.path) || 'Saved memory', raw.updated_at, project)
      for (const file of items(raw.memory_files)) {
        const entry = object(file)
        addNote(entry.content, leafName(entry.path) || 'Memory file', entry.updated_at,
          /(?:^|[\\/])projects?[\\/]/i.test(str(entry.path)))
      }
      for (const [key, note] of Object.entries(object(raw.project_memories))) {
        addNote(str(note) || object(note).content, 'Project ' + digest(key).slice(0, 8), object(note).updated_at, true)
      }
    }
  }
  for (const input of archiveSources(paths, warnings, supplied)) {
    const data = object(input.value)
    const parts = data.data_files ?? data.export_files ?? data.logical_files
    if (input.kind === 'manifest' || Array.isArray(parts)) {
      hasManifest = true
      for (const part of items(parts)) {
        const name = leafName(object(part).filename ?? object(part).name ?? part).toLowerCase()
        if (name) requested.add(name)
      }
      if (Number.isSafeInteger(data.total_files) && Number(data.total_files) > expected) expected = Number(data.total_files)
    } else if (input.kind === 'memory' || 'conversations_memory' in data || 'memory_files' in data ||
               'project_memories' in data || 'memories' in data || 'memory' in data) {
      memory(input.value, input.label, input.project)
      for (const item of items(data.memories)) memory(item, 'Saved memory')
    } else {
      for (const raw of Array.isArray(data.conversations) ? data.conversations : [input.value]) {
        const chat = object(raw)
        if (Array.isArray(chat.chat_messages) || Array.isArray(chat.messages)) {
          messages += items(chat.chat_messages ?? chat.messages).length
          if (threads.size >= 100_000 || messages > 1_000_000) throw new Error('Too many conversations or messages. Import fewer parts at once.')
          if (mergeChat(chat, threads, warnings)) duplicates++
        } else warnings.add('Some records could not be recognized as Claude chats or memory.')
      }
    }
  }
  if (!threads.size && !notes.size) {
    if (hasManifest) throw new Error('The manifest contains links only. Download the ZIP parts yourself, then select them together.')
    throw new Error('No Claude conversations or memories were found in these files.')
  }
  const missingParts = [...requested].filter(name => !supplied.has(name)).length + Math.max(0, expected - requested.size)
  if (missingParts) warnings.add('Some files listed in the manifest were not supplied. Check the original export for other ZIP parts.')
  const conversations = [...threads.values()].map(t => toThread(t, warnings))
    .sort((a, b) => when(b.time) - when(a.time) || a.id.localeCompare(b.id))
  return { conversations, memories: [...notes.values()], warnings: [...warnings], duplicates, missingParts }
}
