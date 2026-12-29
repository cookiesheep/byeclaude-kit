import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { type Assets, excluded, inside, portable, privateName } from './assets-io.js'

export type Attributes = Map<string, string[]>
export type Markdown = { fields: Attributes, body: string, valid: boolean }

function scalar(value: string): string | undefined {
  const raw = value.trim().replace(/\s+#.*$/u, '').trimEnd()
  if (raw.length > 4096 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(raw)) return
  if (raw.startsWith('"')) {
    try {
      const s: unknown = JSON.parse(raw)
      return typeof s === 'string' ? s : undefined
    } catch { return }
  }
  if (raw.startsWith("'")) return raw.endsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : undefined
  if (/^[&!]|^<<:/.test(raw)) return
  return raw
}

// Split flow-style lists while retaining commas inside quoted values and glob brace expressions.
function values(raw: string): string[] | undefined {
  const input = raw.trim().replace(/\s+#.*$/u, '').trim()
  if (!input.startsWith('[')) {
    const s = scalar(input)
    return s === undefined ? undefined : [s]
  }
  if (!input.endsWith(']')) return
  let start = 1, braces = 0, quote = ''
  const list: string[] = []
  for (let i = 1; i < input.length; i++) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') i++
      else if (quote === ch && ch === "'" && input[i + 1] === "'") i++
      else if (quote === ch) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '{') braces++
    else if (ch === '}') braces--
    else if ((ch === ',' && !braces) || i === input.length - 1) {
      const s = scalar(input.slice(start, i))
      if (s === undefined) return
      if (s) list.push(s)
      start = i + 1
    }
    if (braces < 0) return
  }
  return !quote && !braces ? list : undefined
}

/** Parse only the documented portable subset. Unknown nested YAML cannot activate instructions. */
export function markdown(text: string): Markdown {
  const value = text.replace(/^\uFEFF/, '')
  const fields: Attributes = new Map()
  const invalid = { body: text, fields, valid: false }
  if (!/^---[ \t]*\r?\n/.test(value)) return { body: value, fields, valid: true }
  const m = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(value)
  if (!m || m.index || m[1]!.length > 65536) return invalid
  const lines = m[1]!.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const match = /^([a-z][\w-]*):[ \t]*(.*)$/i.exec(line)
    if (!match || fields.has(match[1]!)) return invalid
    const key = match[1]!
    const raw = match[2]!.trim()
    const list: string[] = []
    if (!raw || raw.startsWith('#') || /^[>|][+-]?$/.test(raw)) {
      while (i + 1 < lines.length && (!lines[i + 1]!.trim() || /^\s|^- /.test(lines[i + 1]!))) {
        const item = lines[++i]!.trim()
        if (!item || item.startsWith('#')) continue
        if (/^[>|]/.test(raw)) list.push(item)
        else if (key === 'metadata' && /^[\w.-]+:/.test(item)) list.push(item)
        else {
          if (!item.startsWith('- ')) return invalid
          const single = scalar(item.slice(2))
          if (single === undefined) return invalid
          list.push(single)
        }
      }
      if (/^[>|]/.test(raw)) fields.set(key, [list.join(raw.startsWith('|') ? '\n' : ' ')])
      else fields.set(key, list)
    } else {
      const items = values(raw)
      if (!items) return invalid
      fields.set(key, items)
    }
  }
  return { body: value.slice(m[0].length), fields, valid: true }
}

export function splitScope(input: string): string[] | undefined {
  let depth = 0
  let current = ''
  const result: string[] = []
  for (const c of input) {
    if (c === '{') depth++
    if (c === '}') depth--
    if (depth < 0) return
    if (!depth && c === ',') { result.push(current.trim()); current = '' }
    else current += c
  }
  if (depth) return
  result.push(current.trim())
  return result
}

export function pathsOf(fields: Attributes): string[] | undefined {
  if (fields.has('paths') && fields.has('globs')) return
  const raw = fields.get('paths') ?? fields.get('globs')
  if (!raw) return []
  if (!raw.length || raw.length > 100) return
  const patterns = new Set<string>()
  for (const entry of raw) {
    const parts = splitScope(entry)
    if (!parts) return
    for (const p of parts) {
      const glob = p.replace(/^\.\//, '')
      if (!glob || glob === '/' || /^!|^\/\/|[\p{Cc}\\:\x60<>]|(?:^|\/)\.\.?(?:$|\/)/u.test(glob)) return
      if (glob.split('/').some(part => excluded.test(part))) return
      patterns.add(glob)
    }
  }
  return [...patterns]
}

export function hasPersonalPath(text: string) {
  return /(?:[a-z]:[\\/]+users[\\/]+|\/(?:users|home)\/)[^\\/\s]+[\\/]/iu.test(text)
}

// Avoid resolving paths in code examples. Local imports may cross directories only within
// the approved source scope. Omitted tokens must not be re-expanded by Gemini.
export function expandImports(a: Assets, file: string, source: string, root: string, shared: boolean) {
  let count = 0
  let bytes = Buffer.byteLength(source)
  const active = new Set<string>()
  const omitted = '[Local reference retained in source]'
  function walk(current: string, content: string): string {
    active.add(current)
    let fence = ''
    const result = content.split('\n').map(line => {
      const mark = /^\s{0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
      if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
        fence = fence ? '' : mark
        return line
      }
      if (fence || /^(?: {4}|\t)/.test(line)) return line
      return line.replace(/(\x60+)[^\n]*?\1|(?<![\w\\/])@((?:\\ |[^\s\x60'"<>()\[\]{}])+)/gu,
        (whole: string, code: string | undefined, token: string | undefined) => {
          if (code || !token) return whole
          const name = token.replace(/[,.;!?，。]+$/u, '').replaceAll('\\ ', ' ')
          if (!/[.\\/:~]/.test(name) && !/^(?:README|LICENSE|Makefile)$/i.test(name)) return whole
          const path = resolve(dirname(current), name)
          const parts = relative(root, path).split(sep)
          const config = parts.findIndex(p => p.toLowerCase() === '.claude')
          const allowedConfig = config < 0 || /^(?:rules|CLAUDE\.md)$/i.test(parts[config + 1] ?? '')
          if (/^[~/\\]|[\\:]/.test(name) || isAbsolute(name) || !inside(root, path)
            || !allowedConfig || parts.some(p => excluded.test(p) || privateName.test(p)
              || /^(?:\.codex|\.agents|\.cursor|\.gemini|settings[^/]*\.json|\.mcp\.json)$/i.test(p))
            || (shared && (a.ignored(path) || /\.local\./i.test(basename(path))))) {
            a.warn('An import referenced a private or external location. Kept out of generated instructions.')
            return omitted
          }
          if (active.has(path) || active.size > 4 || ++count > 128 || bytes > 2 * 1024 * 1024) {
            a.warn('A cyclic, deep or oversized import was excluded.')
            return omitted
          }
          const imported = a.text(path)
          if (imported === undefined || (shared && hasPersonalPath(imported)) || /<!--\s*\/?byeclaude-kit\b/i.test(imported)) {
            a.warn('Import missing, unreadable or unsafe. Review local sources.')
            return omitted
          }
          bytes += Buffer.byteLength(imported)
          if (bytes > 2 * 1024 * 1024) {
            a.warn('Expanded imports exceed 2 MiB. Additional references were excluded.')
            return omitted
          }
          return '\n\n' + rebase(walk(path, imported), path, current, root).trimEnd() + '\n\n' + token.slice(name.replaceAll(' ', '\\ ').length)
        })
    }).join('\n')
    active.delete(current)
    return result
  }
  return walk(file, source)
}

/** Rebase local Markdown links for rules moved between folders. Never dereference the links. */
export function rebase(text: string, from: string, to: string, root: string) {
  if (dirname(from) === dirname(to)) return text
  let fence = ''
  return text.split('\n').map(line => {
    const mark = /^\s{0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? '' : mark
      return line
    }
    if (fence) return line
    return line.replace(/(\x60+).*?\1|(\]\()(<[^>]+>|[^\s)]+)/g, (s, ticks: string, prefix: string, target: string) => {
      if (ticks || !target) return s
      const link = target.replace(/^<|>$/g,'')
      if (/^(?:[a-z]+:|[#/\\])/i.test(link)) return s
      const dest = resolve(dirname(from), link)
      if (!inside(root, dest)) return s
      const path = portable(relative(dirname(to), dest))
      return prefix + (target.startsWith('<') || /\s/.test(path) ? '<' + path + '>' : path)
    })
  }).join('\n')
}
