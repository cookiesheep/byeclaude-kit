import { patch, type Edit } from './toml.js'
import type { LicenseCheck } from './manifest.js'

const annotation = 'org.opencontainers.image.licenses'

interface Instruction { op: string, args: string, offsets: number[] }

function instructions(source: string) {
  const lines: { start: number, value: string }[] = []
  for (const match of source.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    if (match[0]) lines.push({ start: match.index, value: match[0].replace(/[\r\n]+$/, '') })
  }
  let escape = '\\'
  let directives = true
  const result: Instruction[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (directives) {
      const directive = /^[ \t]*#[ \t]*([\w-]+)[ \t]*=[ \t]*(.*?)[ \t]*$/i.exec(line.value)
      if (directive?.[1]?.toLowerCase() === 'escape') {
        escape = directive[2]!
        if (escape !== '\\' && escape !== '`') throw Error('Unknown Dockerfile escape directive')
      }
      if (!directive) directives = false
    }
    if (/^\s*(?:#|$)/.test(line.value)) continue
    const op = /^[ \t]*([A-Za-z]+)[ \t]+/.exec(line.value)
    if (!op) throw Error('Ambiguous Dockerfile syntax. Verify the final build stage.')
    const instruction: Instruction = { op: op[1]!.toUpperCase(), args: '', offsets: [] }
    let skip = op[0].length
    for (;;) {
      const part = lines[i]
      if (!part) throw Error('Unfinished Dockerfile continuation')
      const chunk = part.value.slice(skip)
      if (skip || !/^\s*(?:#|$)/.test(chunk)) {
        const tail = chunk.trimEnd()
        let pos = tail.length
        while (pos && tail[pos - 1] === escape) pos--
        const continued = (tail.length - pos) % 2 === 1
        const portion = continued ? tail.slice(0, -1) : chunk
        instruction.args += portion
        // Map each label token back to the unmodified physical line(s).
        if (instruction.op === 'LABEL') {
          for (let n = 0; n < portion.length; n++) instruction.offsets.push(part.start + skip + n)
        }
        if (!continued) break
      }
      skip = 0
      i++
    }
    if (!instruction.args.trim()) throw Error('Empty Dockerfile instruction')
    result.push(instruction)
    if (!['RUN', 'COPY', 'ADD'].includes(instruction.op) || !instruction.args.includes('<<')) continue
    // Skip heredoc bodies, which can themselves contain complete example Dockerfiles.
    const delimiters = instruction.args.matchAll(/(?:^|[ \t])\d*<<(-?)[ \t]*(["']?)([^\s'"<>]+)\2(?=[ \t]|$)/g)
    let seen = false
    for (const m of delimiters) {
      seen = true
      for (;;) {
        const part = lines[++i]
        if (!part) throw Error('Unclosed Dockerfile heredoc. Verify the final stage.')
        if ((m[1] ? part.value.replace(/^\t+/, '') : part.value) === m[3]) break
      }
    }
    if (!seen) throw Error('Review unsupported Dockerfile heredoc syntax before labeling the image.')
  }
  return { instructions: result, escape }
}

interface Word { start: number, end: number, key: string, equal: number }
function labelWords(args: string, escape: string) {
  const words: Word[] = []
  let index = 0
  while (index < args.length) {
    if (/\s/.test(args[index]!)) { index++; continue }
    const start = index
    let quote = ''
    let key = ''
    let equal = -1
    while (index < args.length) {
      const c = args[index]!
      if (!quote && /\s/.test(c)) break
      if (c === escape && quote !== "'") {
        if (++index === args.length) throw Error('Unfinished Docker label escape')
        if (equal === -1) key += args[index]
      } else if (quote && c === quote) quote = ''
      else if (!quote && (c === '"' || c === "'")) quote = c
      else if (!quote && c === '=' && equal === -1) equal = index
      else if (equal === -1) key += c
      index++
    }
    if (quote) throw Error('Unclosed Docker label quote')
    words.push({ start, end: index, key, equal })
  }
  return words
}

export function dockerManifest(text: string, spdx: string, warnings: string[], eol: string, check?: LicenseCheck) {
  const { instructions: commands, escape } = instructions(text)
  const start = commands.findLastIndex(c => c.op === 'FROM')
  if (start < 0) throw Error('Cannot label a Dockerfile without a FROM stage')
  if (commands.slice(0, start).some(c => c.op === 'FROM')) {
    warnings.push('Only the final image is labeled. Review mixed-license contents and any published intermediate stages.')
  }
  const encoded = JSON.stringify(spdx)
  const label = annotation + '=' + encoded
  let license: Edit | undefined
  let declared = ''
  for (const command of commands.slice(start + 1)) {
    if (command.op !== 'LABEL') continue
    const { args, offsets } = command
    const words = labelWords(args, escape)
    if (words[0]?.equal === -1) {
      if (words[0].key === annotation) {
        license = { from: offsets[words[0].start]!, to: offsets[words.at(-1)!.end - 1]! + 1, data: label }
        declared = args.slice(words[0].end).trim()
      }
      continue
    }
    for (const word of words) {
      if (word.equal < 0 || !word.key) throw Error('Review mixed Docker LABEL syntaxes before rewriting.')
      if (word.key !== annotation) continue
      const from = word.equal + 1 === word.end ? offsets[word.equal]! + 1 : offsets[word.equal + 1]!
      license = { from, to: offsets[word.end - 1]! + 1, data: encoded }
      declared = args.slice(word.equal + 1, word.end)
    }
  }
  if (license) {
    check?.('expression', declared.replace(/^(["'])(.*)\1$/, '$2'))
    if (/[\r\n]/.test(text.slice(license.from, license.to))) throw Error('Review a multiline license label before rewriting.')
    return patch(text, [license])
  }
  const endsLine = text.endsWith('\n')
  return text + (endsLine ? '' : eol) + 'LABEL ' + label + (endsLine ? eol : '')
}
