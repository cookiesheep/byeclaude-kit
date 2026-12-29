import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, posix, resolve } from 'node:path'
import { readZip, zipDefaults } from './zip.js'

type Kind = 'conversation' | 'memory' | 'manifest' | 'auto'
interface Source { name: string; bytes: Buffer; kind: Kind }
export interface ArchiveSource { kind: Kind; value: unknown; label: string; project: boolean }

const chatName = /(?:^|\/)(?:(?:chat_)?conversations?(?:[-_]\d+)?|(?:design_chats|conversations)\/[^/]+)\.json$/i
const memoryName = /(?:^|\/)(?:memor(?:y|ies)(?:[-_]\d+)?\.json|memor(?:y|ies)\/[^/]+\.json)$/i
const manifestName = /(?:^|\/)(?:export_)?manifest(?:[-_][^/]*)?\.json$/i
const noteName = /\.(?:md|txt)$/i
const memoryNote = /(?:^|\/)(?:memor(?:y|ies)\/.+|profile|preferences|memor(?:y|ies))\.(?:md|txt)$/i
const zipName = /\.zip$/i
const ignored = /(?:^|\/)(?:\.|__MACOSX(?:$|\/))/i

function kindFor(name: string, explicit: boolean, notes: boolean): Kind | undefined {
  if (chatName.test(name)) return 'conversation'
  if (memoryName.test(name)) return 'memory'
  if (manifestName.test(name)) return 'manifest'
  if (noteName.test(name) && (explicit || memoryNote.test(name) || (notes && /\.md$/i.test(name)))) return 'memory'
  if (explicit && /\.json$/i.test(name)) return 'auto'
  return undefined
}

function checkRoom(bytes: number, entries: number) {
  if (bytes > zipDefaults.maxBytes || entries > zipDefaults.maxEntries) {
    throw new Error('Archive batch limit exceeded. Import fewer ZIP parts at a time.')
  }
}

// Only local paths supplied by the caller are read. Manifest names and URLs
// are never resolved, opened, emitted in warnings, or added as clickable links.
function* inputs(paths: readonly string[], warnings: Set<string>, supplied: Set<string>): Generator<Source> {
  let expanded = 0
  let scanned = 0
  const visited = new Set<string>()
  function* visit(path: string, name: string, depth: number, notes: boolean): Generator<Source> {
    if (visited.has(path)) return
    visited.add(path)
    checkRoom(expanded, ++scanned)
    if (depth > 12) throw new Error('Export directory nesting limit exceeded.')
    const info = lstatSync(path)
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
      if (depth === 0) throw new Error('Select regular files or directories without symbolic links.')
      warnings.add('Skipped a symbolic link or special file in the export directory.')
      return
    }
    if (info.isDirectory()) {
      const children = readdirSync(path).sort()
      const noteFolder = notes || /^memor(?:y|ies)(?:[-_].*)?$/i.test(basename(path))
        || (depth === 0 && !children.some(n => zipName.test(n) || /\.json$/i.test(n)))
      for (const child of children) {
        if (ignored.test(child)) continue
        yield* visit(join(path, child), name ? name + '/' + child : child, depth + 1, noteFolder)
      }
      return
    }
    name ||= basename(path)
    const kind = kindFor(name, !depth, notes)
    const zipped = zipName.test(name)
    if (!kind && !zipped) {
      if (!depth) throw new Error('Expected a ZIP, a JSON export, or a memory Markdown or text file.')
      return
    }
    if (info.size > (zipped ? zipDefaults.maxArchiveBytes : zipDefaults.maxEntryBytes)) {
      throw new Error('Export file exceeds the local import size limit.')
    }
    supplied.add(basename(path).toLowerCase())
    const bytes = readFileSync(path)
    if (!zipped && kind) {
      expanded += bytes.length
      checkRoom(expanded, scanned)
      yield { name, bytes, kind }
      return
    }
    checkRoom(expanded + 1, scanned + 1)
    const files = readZip(bytes, { maxBytes: zipDefaults.maxBytes - expanded, maxEntries: zipDefaults.maxEntries - scanned })
    scanned += files.size
    const names = [...files.keys()].filter(n => !ignored.test(n))
    const onlyNotes = names.every(n => noteName.test(n) || manifestName.test(n)) ||
      (names.some(n => memoryNote.test(n)) && !names.some(n => chatName.test(n)))
    let selected = 0
    for (const [entry, data] of files) {
      expanded += data.length
      if (ignored.test(entry)) continue
      const detected = kindFor(entry, false, onlyNotes)
      if (detected) {
        selected++
        yield { name: entry, bytes: data, kind: detected }
      }
    }
    if (!selected) warnings.add('A ZIP contained no recognized chats or memories. Unrelated export categories are skipped.')
  }
  try {
    for (const path of paths) yield* visit(resolve(path), '', 0, false)
  } catch (error) {
    if (error instanceof Error && 'code' in error) throw new Error('Cannot read a local export file. Check the path and permissions.')
    throw error
  }
}

function decode(bytes: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('Export text must be valid UTF-8.') }
}

function parse(bytes: Buffer): unknown {
  const value = decode(bytes)
  try { return JSON.parse(value) as unknown }
  catch { throw new Error('Invalid JSON in the local export. Check for missing or incomplete parts.') }
}

// Split large top-level arrays at JSON token boundaries. Only one chat's
// source tree needs to stay live while producing the normalized transcript.
function* records(bytes: Buffer): Generator<unknown> {
  let p = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0
  const space = (c: number | undefined) => c === 9 || c === 10 || c === 13 || c === 32
  while (space(bytes[p])) p++
  if (bytes[p] !== 91 || bytes.length < 4 * 1024 * 1024) {
    const value = parse(bytes)
    if (Array.isArray(value)) yield* value
    else yield value
    return
  }
  let from = ++p
  let depth = 0
  let quoted = false
  let items = 0
  for (; p < bytes.length; p++) {
    const code = bytes[p]
    if (quoted && code === 92) p++
    else if (code === 34) quoted = !quoted
    else if (!quoted) {
      if (code === 123 || code === 91) depth++
      else if (code === 125 || (code === 93 && depth)) depth--
      else if (depth === 0 && (code === 44 || code === 93)) {
        const slice = bytes.subarray(from, p)
        if (items || code === 44 || !slice.every(space)) yield parse(slice)
        items++
        if (code === 93 && bytes.subarray(p + 1).every(space)) return
        if (code === 93) break
        from = p + 1
      }
    }
  }
  throw new Error('Invalid or truncated JSON array in export.')
}

export function* archiveSources(paths: readonly string[], warnings: Set<string>, supplied: Set<string>): Generator<ArchiveSource> {
  for (const { name, bytes, kind } of inputs(paths, warnings, supplied)) {
    const label = posix.basename(name)
    const project = /(?:^|\/)projects?\//i.test(name)
    if (noteName.test(name)) yield { kind: 'memory', value: decode(bytes), label, project }
    else for (const value of records(bytes)) yield { kind, value, label, project }
  }
}
