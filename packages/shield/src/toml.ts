// Range-preserving TOML scanner. Only interpret values needed for licensing.
// Offsets are UTF-16 string positions in the original source, including comments.
export interface Token { start: number, end: number, raw: string }
export interface Field {
  path: string[]
  key: Token[]
  value: Token[]
  start: number
  end: number
}
export interface Table { path: string[], array: boolean, end: number, fields: Field[] }
export interface Edit { from: number, to: number, data: string }

export function patch(source: string, edits: Edit[]) {
  const result: string[] = []
  let offset = 0
  // An insertion at a replaced field's start must precede the replacement.
  for (const { from, to, data } of edits.sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (from < offset || to < from || to > source.length) throw Error('Overlapping manifest changes')
    result.push(source.slice(offset, from), data)
    offset = to
  }
  result.push(source.slice(offset))
  return result.join('')
}

function invalid(): never { throw Error('Ambiguous or malformed TOML. Review the original file.') }

function quotedEnd(text: string, start: number) {
  const quote = text[start]!
  const multi = text.startsWith(quote.repeat(3), start)
  let index = start + (multi ? 3 : 1)
  while (index < text.length) {
    const char = text[index]!
    if (char === quote) {
      if (!multi) return index + 1
      if (text.startsWith(quote.repeat(3), index)) {
        index += 3
        // TOML allows one or two literal quotes immediately preceding the delimiter.
        for (let n = 0; n < 2 && text[index] === quote; n++) index++
        return index
      }
    }
    if (!multi && /[\r\n]/.test(char)) invalid()
    if (char === '\\' && quote === '"') {
      if (index + 1 >= text.length || (!multi && /[\r\n]/.test(text[index + 1]!))) invalid()
      index++
    }
    index++
  }
  return invalid()
}

function statements(text: string) {
  const out: Token[][] = []
  let current: Token[] = []
  const stack: string[] = []
  let index = 0
  while (index < text.length) {
    const char = text[index]!
    if (char === '#') {
      const eol = text.indexOf('\n', index)
      index = eol === -1 ? text.length : eol
      continue
    }
    if (char === '\n' && !stack.length && current.length) {
      out.push(current)
      current = []
    }
    if (/[ \r\n\t]/.test(char)) { index++; continue }
    const start = index
    if (char === '"' || char === "'") index = quotedEnd(text, index)
    else if (/[[\]{},.=]/.test(char)) {
      if (char === '[' || char === '{') stack.push(char)
      if ((char === ']' && stack.pop() !== '[') || (char === '}' && stack.pop() !== '{')) invalid()
      index++
    } else {
      while (index < text.length && !/[ \t\r\n#"'[\]{},.=]/.test(text[index]!)) index++
      if (index === start) invalid()
    }
    current.push({ start, end: index, raw: text.slice(start, index) })
  }
  if (stack.length) invalid()
  if (current.length) out.push(current)
  return out
}

// Supported short TOML strings include both literal and escaped forms. Complex
// multiline text outside changed fields stays opaque and is never reserialized.
export function asString(token: Token): string {
  const s = token.raw
  if (s.startsWith("'''") || s.startsWith('"""')) invalid()
  if (s.startsWith("'")) return s.slice(1, -1)
  if (!s.startsWith('"')) invalid()
  try {
    const string = JSON.parse(s.replace(/\\\\|\\U([\da-fA-F]{8})|\\x([\da-fA-F]{2})|\\e/g,
      (match: string, long?: string, short?: string) => {
        if (match === '\\\\') return match
        return JSON.stringify(String.fromCodePoint(parseInt(long ?? short ?? '1b', 16))).slice(1, -1)
      }))
    if (typeof string === 'string') return string
  } catch { invalid() }
  return invalid()
}

export function keyPart(token: Token) {
  return /^[\w-]+$/.test(token.raw) ? token.raw : asString(token)
}

function keyPath(tokens: Token[]) {
  if (tokens.length % 2 !== 1) invalid()
  const path: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    if (!(i % 2)) path.push(keyPart(tokens[i]!))
    else if (tokens[i]!.raw !== '.') invalid()
  }
  return path
}

export function tomlTables(text: string) {
  let table: Table = { path: [], array: false, fields: [], end: 0 }
  const tables: Table[] = [table]
  let keys = new Set<string>()
  for (const tokens of statements(text)) {
    const last = tokens.at(-1)!
    if (tokens[0]!.raw === '[') {
      const array = tokens[1]?.raw === '['
      const size = array ? 2 : 1
      if (last.raw !== ']' || (array && tokens.at(-2)?.raw !== ']')) invalid()
      table = { path: keyPath(tokens.slice(size, -size)), array, end: last.end, fields: [] }
      tables.push(table)
      keys = new Set()
      continue
    }
    const ix = tokens.findIndex(t => t.raw === '=')
    if (ix < 1 || ix === tokens.length - 1) invalid()
    const key = tokens.slice(0, ix)
    const path = keyPath(key)
    const id = JSON.stringify(path)
    if (keys.has(id)) invalid()
    keys.add(id)
    const value = tokens.slice(ix + 1)
    if (value.length > 1 && !['[', '{'].includes(value[0]!.raw) &&
        (value[0]!.raw.startsWith('"') || value[0]!.raw.startsWith("'") || value.some(t => t.raw === '='))) {
      invalid()
    }
    table.fields.push({ path, key, value, start: key[0]!.start, end: last.end })
  }
  return tables
}

export function stringItems(field: Field) {
  const tokens = field.value
  if (tokens[0]?.raw !== '[' || tokens.at(-1)?.raw !== ']') invalid()
  const out: { text: string, token: Token }[] = []
  for (let i = 1; i < tokens.length - 1; i++) {
    const token = tokens[i]!
    if (i % 2) out.push({ token, text: asString(token) })
    else if (token.raw !== ',') invalid()
  }
  return out
}

export function addStrings(text: string, field: Field, values: string[], eol: string): Edit[] {
  const items = stringItems(field)
  const present = new Set(items.map(item => item.text))
  const missing = [...new Set(values)].filter(v => !present.has(v)).map(v => JSON.stringify(v))
  if (!missing.length) return []
  const close = field.value.at(-1)!.start
  const last = field.value.at(-2)!
  const comma = last.raw === ','
  const lineStart = text.lastIndexOf('\n', close - 1) + 1
  if (lineStart > last.end && /^[ \t]*$/.test(text.slice(lineStart, close))) {
    const origin = items.at(-1)?.token.start
    const margin = origin === undefined ? '' : text.slice(text.lastIndexOf('\n', origin - 1) + 1, origin)
    const indent = margin && !margin.trim() ? margin : text.slice(lineStart, close) + '    '
    const extra: Edit[] = []
    if (items.length && !comma) extra.push({ from: last.end, to: last.end, data: ',' })
    extra.push({ from: lineStart, to: lineStart, data: missing.map(v => indent + v + ',' + eol).join('') })
    return extra
  }
  const separator = !items.length ? '' : comma ? ' ' : ', '
  return [{ from: last.end, to: last.end, data: separator + missing.join(', ') + (comma ? ',' : '') }]
}

export function addFields(text: string, table: Table, lines: string[], eol: string): Edit[] {
  if (!lines.length) return []
  const after = text.indexOf('\n', table.end)
  if (after < 0) return [{ from: text.length, to: text.length, data: eol + lines.join(eol) }]
  const start = table.fields[0]?.start
  const indent = start === undefined ? '' : text.slice(text.lastIndexOf('\n', start - 1) + 1, start)
  return [{ from: after + 1, to: after + 1, data: lines.map(line => indent + line + eol).join('') }]
}

export function replaceField(field: Field, value: string): Edit {
  return { from: field.value[0]!.start, to: field.end, data: value }
}
