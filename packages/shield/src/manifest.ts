import { parseSettings } from '../../core/src/mcp-edit.js'
import { SPDX } from './license.js'
import { cargoManifest, pythonManifest } from './manifest-toml.js'
import { dockerManifest } from './manifest-docker.js'

export type ManifestKind = 'npm' | 'cargo' | 'python' | 'docker'
export interface ManifestResult { text: string, warnings: string[], blocked: boolean }

export function manifestKind(filename: string): ManifestKind | undefined {
  const name = filename.split(/[\\/]/).at(-1)!
  if (name === 'package.json') return 'npm'
  if (name === 'Cargo.toml') return 'cargo'
  if (name === 'pyproject.toml') return 'python'
  if (/\.(?:dockerignore|containerignore|md|txt|ya?ml|json|toml|bak|orig|template|patch|diff)$/i.test(name)) return undefined
  if (/^(?:(?:Dockerfile|Containerfile)(?:\..+)?|.+\.(?:Dockerfile|Containerfile))$/i.test(name)) return 'docker'
  return undefined
}

function npmManifest(source: string, path: string, eol: string) {
  let pkg: Record<string, unknown>
  try {
    JSON.parse(source)
    // Scan key uniqueness as well. JSON.parse alone silently discards repeated keys.
    pkg = parseSettings(source)
  } catch { throw Error('Invalid or duplicate keys in package.json') }
  if (Object.hasOwn(pkg, 'licenses')) throw Error('Replace obsolete npm licenses metadata before conversion.')
  const next = 'SEE LICENSE IN ' + path
  if (pkg.license === next) return source
  if (Object.hasOwn(pkg, 'license') && typeof pkg.license !== 'string') {
    throw Error('Review a non-string package.json license before replacing it.')
  }
  // Find only the root string token. Nested dependency headers and scripts are opaque.
  let depth = 0
  let pending = false
  for (const match of source.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}]/g)) {
    const token = match[0]
    if (token === '{' || token === '[') depth++
    else if (token === '}' || token === ']') depth--
    else if (depth === 1) {
      if (pending) return source.slice(0, match.index) + JSON.stringify(next) + source.slice(match.index + token.length)
      if (JSON.parse(token) === 'license') {
        let i = match.index + token.length
        while (/\s/.test(source[i] ?? '')) i++
        pending = source[i] === ':'
      }
    }
  }
  if (Object.hasOwn(pkg, 'license')) throw Error('Ambiguous root license in package.json')
  const open = source.indexOf('{')
  const close = source.lastIndexOf('}')
  const inside = source.slice(open + 1, close)
  const content = inside.trimEnd()
  const multiline = inside.includes('\n')
  const margin = multiline ? eol + (inside.match(/\n([ \t]*)"/)?.[1] ?? '  ')
    : content && /,\s+"/.test(content) ? ' ' : ''
  const colon = multiline || /":\s+/.test(inside) ? ': ' : ':'
  const field = '"license"' + colon + JSON.stringify(next)
  const at = open + 1 + content.length
  return source.slice(0, at) + (content ? ',' : '') + margin + field + source.slice(at)
}

export function rewriteManifest(
  filename: string,
  input: string,
  options: { licensePath?: string } = {},
): ManifestResult {
  const warnings: string[] = []
  const path = options.licensePath ?? 'LICENSE'
  const kind = manifestKind(filename)
  const bom = input.startsWith('\ufeff') ? '\ufeff' : ''
  const eol = input.includes('\r\n') ? '\r\n' : '\n'
  if (!kind) return { text: input, warnings: ['Unsupported manifest name'], blocked: true }
  if (!/^[\w./-]+$/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..')) {
    return { text: input, warnings: ['Choose a package-relative license path with no traversal.'], blocked: true }
  }
  function convert(source: string, notes: string[]) {
    if (kind === 'npm') return npmManifest(source, path, eol)
    if (kind === 'cargo') return cargoManifest(source, path, notes, eol)
    if (kind === 'python') return pythonManifest(source, path, SPDX, notes, eol)
    return dockerManifest(source, SPDX, notes, eol)
  }
  try {
    if (input.includes('\0') || /\r(?!\n)/.test(input)) throw Error('Unsupported manifest encoding or line endings')
    const updated = convert(input.slice(bom.length), warnings)
    if (convert(updated, []) !== updated) throw Error('Unstable manifest rewrite. Review this file manually.')
    return { text: bom + updated, warnings, blocked: false }
  } catch (err) {
    warnings.push(err instanceof Error ? err.message : 'Cannot safely rewrite this manifest')
    return { text: input, warnings, blocked: true }
  }
}
