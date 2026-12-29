import { posix } from 'node:path'
import {
  base, cleanName, fields, Inventory, license, object, pyName, records, string, strongest, version,
} from './dependencies-data.js'
import type { DependencyScope } from './dependencies-license.js'

type Kind = 'python' | 'cargo'
type Edge = { name: string, scope: DependencyScope }
interface Resolution {
  source: string
  name: string
  license: string | null
  version: string
  scope?: DependencyScope
  edges?: Edge[]
}
const unquote = (input: string) => input.trim().replace(/^["'](.*)["']$/s, '$1')
const attribute = (name: string, raw: string) => new RegExp('\\b' + name + '\\s*=\\s*["\']([^"\']*)["\']').exec(raw)?.[1]
const literals = (raw: string) => [...raw.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map(m => m[1] ?? m[2]!)
const identifier = (specifier: string) => /^\s*([a-z0-9_][a-z0-9_.-]*)/i.exec(specifier)?.[1] ?? ''
const norm = (kind: Kind, name: string) => kind === 'cargo' ? name : pyName(name)
const pyVersion = (raw: string) => version(raw.replace(/^[\w.-]+(?:\[[^\]]+\])?/, '').split(';')[0]?.trim().replace(/^==/, ''))

/** A read-only token pass over dependency fields. Preserve no source URLs or arbitrary metadata.
 * Degrade unsupported TOML to a visible warning instead of claiming a complete inventory. */
function* statements(text: string, inv: Inventory): Generator<[string, string, string]> {
  let table = '', raw = '', quote = '', depth = 0, escape = false
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    let end = line.length
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!
      if (quote) {
        if (escape) { escape = false; continue }
        if (quote[0] === '"' && ch === '\\') { escape = true; continue }
        if (line.startsWith(quote, i)) { i += quote.length - 1; quote = '' }
        continue
      }
      if (ch === '#') { end = i; break }
      if (ch === '"' || ch === "'") {
        quote = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch
        i += quote.length - 1
      } else if (ch === '[' || ch === '{') depth++
      else if (ch === ']' || ch === '}') depth--
    }
    raw += line.slice(0, end).trim() + ' '
    if (depth < 0 || raw.length > 4 * 1024 * 1024) {
      inv.warn('Oversized or invalid TOML section. Check dependency evidence manually.')
      return
    }
    if (quote || depth) continue
    const statement = raw.trim()
    raw = ''
    if (!statement) continue
    if (statement.startsWith('[')) {
      table = statement.replace(/^\[\[?|\]\]?$/g, '').replace(/["']/g, '')
      yield [table, '', statement.startsWith('[[') ? 'array' : 'table']
    } else {
      const eq = statement.indexOf('=')
      if (eq > 0) yield [table, unquote(statement.slice(0, eq)), statement.slice(eq + 1).trim()]
      else inv.warn('Unrecognized TOML dependency statement. Review the source manifest.')
    }
  }
  if (depth || quote) inv.warn('Incomplete TOML dependency metadata. Review the source manifest.')
}

interface Unit {
  direct: Map<string, Resolution>
  packages: Resolution[]
  local: Set<string>
}
function addDirect(unit: Unit, name: string, spec: string, scope: DependencyScope, source: string) {
  if (!name || !cleanName(name)) return
  const old = unit.direct.get(name)
  unit.direct.set(name, { name, version: spec, scope: strongest(old?.scope, scope), source, license: null })
}

function parseManifest(inv: Inventory, file: string, kind: Kind, unit: Unit) {
  const cargo = kind === 'cargo'
  let dependency: { name: string, scope: DependencyScope, version: string } | undefined
  const flush = () => { if (dependency) addDirect(unit, dependency.name, dependency.version, dependency.scope, file) }
  for (const [table, key, raw] of statements(inv.files.get(file)!, inv)) {
    if (key === 'name' && (table === (cargo ? 'package' : 'project') || (!cargo && table === 'tool.poetry'))) {
      unit.local.add(norm(kind, unquote(raw)))
    }
    if (cargo) {
      const section = /(?:^|\.)(dev-dependencies|build-dependencies|dependencies)(?:\.([\w-]+))?$/.exec(table)
      if (!key) {
        flush()
        dependency = section?.[2] ? { name: section[2], version: '?',
          scope: section[1] === 'dependencies' ? 'runtime' : 'development' } : undefined
      } else if (dependency) {
        if (key === 'package') dependency.name = unquote(raw)
        if (key === 'version') dependency.version = version(unquote(raw))
        if (key === 'optional' && raw === 'true') dependency.scope = 'optional'
      } else if (section) {
        const dep = attribute('package', raw) ?? key
        const scope = section[1] !== 'dependencies' ? 'development' : /\boptional\s*=\s*true/.test(raw) ? 'optional' : 'runtime'
        addDirect(unit, dep, version(attribute('version', raw) ?? unquote(raw)), scope, file)
      }
      continue
    }
    if (!key) continue
    const py = (spec: string, scope: DependencyScope) => addDirect(unit, pyName(identifier(spec)), pyVersion(spec), scope, file)
    if ((table === 'project' && key === 'dependencies') || table === 'project.optional-dependencies' ||
        table === 'dependency-groups' || table === 'tool.pdm.dev-dependencies' || (table === 'build-system' && key === 'requires') ||
        (table === 'tool.uv' && key === 'dev-dependencies')) {
      for (const value of literals(raw)) {
        if (!/^[-a-z0-9_]/i.test(value)) continue
        py(value, table === 'project' ? 'runtime' : table === 'project.optional-dependencies' ? 'optional' : 'development')
      }
    } else if (/^tool\.poetry\.(?:group\.[\w-]+\.|dev-)?dependencies$/.test(table) && key !== 'python') {
      const scope = table === 'tool.poetry.dependencies' ? /\boptional\s*=\s*true/.test(raw) ? 'optional' : 'runtime' : 'development'
      addDirect(unit, pyName(key), version(attribute('version', raw) ?? unquote(raw)), scope, file)
    } else if (table === 'project' && key === 'dynamic' && literals(raw).includes('dependencies')) {
      inv.warn('Dynamic Python dependencies require built distribution metadata.')
    }
  }
  flush()
}

function parseLock(inv: Inventory, file: string, kind: Kind, unit: Unit, vendor = false) {
  let node: Resolution | undefined
  const emit = () => { if (node?.name) unit.packages.push(node) }
  for (const [table, key, raw] of statements(inv.files.get(file)!, inv)) {
    if (!key && /^(?:package|packages)$/.test(table) && (vendor || raw === 'array')) {
      emit()
      node = { name: '', source: file, version: '?', license: null, edges: [] }
      continue
    }
    if (!node || !key) continue
    if (table === 'package.dependencies') {
      node.edges?.push({ name: norm(kind, key), scope: 'runtime' })
    } else if (table === 'package' || table === 'packages') {
      const value = unquote(raw)
      if (key === 'name') node.name = norm(kind, value)
      else if (key === 'version') node.version = version(value)
      else if (key === 'license' || key === 'license-expression') node.license = license(value)
      else if (key === 'optional' && value === 'true') node.scope = 'optional'
      else if ((key === 'category' && value === 'dev') || (key === 'groups' && literals(raw).every(x => x === 'dev' || x === 'test'))) {
        node.scope = 'development'
      } else if (key === 'dependencies') {
        const names = raw.includes('{') ? [...raw.matchAll(/\bname\s*=\s*["']([^"']+)["']/g)].map(m => m[1]!) : literals(raw)
        for (const item of names) node.edges?.push({ name: norm(kind, identifier(item)), scope: 'runtime' })
      }
    }
  }
  emit()
}

function cargoMetadata(inv: Inventory, file: string, unit: Unit) {
  const metadata = inv.json(file)
  if (!metadata) return
  const roots = new Set(Array.isArray(metadata.workspace_members) ? metadata.workspace_members : [])
  if (object(metadata.resolve)) roots.add(metadata.resolve.root)
  for (const pkg of records(metadata.packages)) {
    const name = string(pkg.name)
    const local = roots.has(pkg.id)
    const edges: Edge[] = []
    for (const dep of records(pkg.dependencies)) {
      const scope = dep.kind === 'dev' || dep.kind === 'build' ? 'development' : dep.optional ? 'optional' : 'runtime'
      if (local) addDirect(unit, string(dep.name), version(dep.req), scope, file)
      else edges.push({ name: string(dep.name), scope })
    }
    if (local) unit.local.add(name)
    else unit.packages.push({ name, source: file, license: license(pkg.license), version: version(pkg.version), edges })
  }
}

function pythonMetadata(inv: Inventory, file: string, unit: Unit) {
  const metadata = inv.files.get(file)!.split(/\r?\n\r?\n/, 1)[0]!.replace(/\r?\n[ \t]+/g, ' ')
  const get = (key: string) => metadata.match(new RegExp('^' + key + ':[ \\t]*(.*)$', 'im'))?.[1]?.trim()
  const name = get('Name')
  if (!name) return inv.warn('Incomplete Python installed metadata.')
  const edges: Edge[] = []
  for (const m of metadata.matchAll(/^Requires-Dist:\s*([^\r\n]+)/gim)) {
    edges.push({ name: pyName(identifier(m[1]!)), scope: /\bextra\s*==/.test(m[1]!) ? 'optional' : 'runtime' })
  }
  const classifiers = [...metadata.matchAll(/^Classifier:\s*License\s*::(?:[^:\r\n]+::)*\s*([^\r\n]+)/gim)]
  const classified = classifiers.length === 1 ? classifiers[0]?.[1] : null
  const declared = license(get('License-Expression')) ?? license(get('License')) ?? license(classified)
  unit.packages.push({ name: pyName(name), version: version(get('Version')), source: file, license: declared, edges })
}

function pipfile(inv: Inventory, file: string, unit: Unit) {
  const tree = inv.json(file)
  if (!tree) return
  for (const [group, deps] of fields(tree)) {
    if (group === '_meta') continue
    for (const [name, info] of fields(deps)) {
      if (!object(info)) continue
      unit.packages.push({ name: pyName(name), source: file, version: version(string(info.version).replace(/^==/, '')),
        license: license(info.license), scope: group === 'default' ? 'runtime' : group === 'develop' ? 'development' : 'unknown' })
    }
  }
}

function requirements(inv: Inventory, file: string, unit: Unit) {
  const dev = /(?:dev|test|lint|docs)/i.test(posix.basename(file))
  for (const line of inv.files.get(file)!.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const spec = line.trim().split(/\s+#|\s+--|\\/)[0]!
    if (!identifier(spec) || /^[\w+.-]+:\/\//.test(spec)) {
      inv.warn('One or more requirements options, VCS entries or local includes need manual review.')
      continue
    }
    addDirect(unit, pyName(identifier(spec)), pyVersion(spec), dev ? 'development' : 'runtime', file)
  }
}

function emitUnit(inv: Inventory, unit: Unit, ecosystem: Kind, dir: string) {
  const graph = new Map<string, Edge[]>()
  const scopes = new Map<string, DependencyScope>()
  const queue: string[] = []
  function assign(name: string, scope: DependencyScope) {
    const next = strongest(scopes.get(name), scope)
    if (scopes.get(name) !== next) { scopes.set(name, next); queue.push(name) }
  }
  for (const [name, item] of unit.direct) assign(name, item.scope!)
  for (const item of unit.packages) {
    const edges = graph.get(item.name) ?? []
    if (item.edges) for (const edge of item.edges) edges.push(edge)
    graph.set(item.name, edges)
    if (unit.local.has(item.name)) continue
    if (item.scope) assign(item.name, item.scope)
  }
  for (let i = 0; i < queue.length; i++) {
    const name = queue[i]!
    const parent = scopes.get(name)!
    for (const edge of graph.get(name) ?? []) {
      assign(edge.name, parent === 'runtime' ? edge.scope : parent)
    }
  }
  for (const [name, item] of unit.direct) if (!graph.has(name)) unit.packages.push(item)
  for (const item of unit.packages) {
    if (unit.local.has(item.name)) continue
    inv.add({ ecosystem, unit: dir, source: item.source, name: item.name, version: item.version,
      license: item.license, scope: scopes.get(item.name) ?? 'unknown', direct: unit.direct.has(item.name) })
  }
}

export function scanLocks(inv: Inventory) {
  const cargo = new Map<string, Unit>()
  const python = new Map<string, Unit>()
  const lookup = (kind: Kind, path: string) => {
    const data = kind === 'cargo' ? cargo : python
    const lock = kind === 'cargo' ? /^(?:Cargo\.lock|cargo-metadata\.json)$/ : /^(?:poetry\.lock|uv\.lock|pdm\.lock|Pipfile\.lock|pylock(?:\.[\w.-]+)?\.toml)$/
    let dir = path
    while (true) {
      if ([...(filesByDir.get(dir) ?? [])].some(name => lock.test(name))) break
      if (dir === '.') { dir = path; break }
      dir = base(dir)
    }
    const entry = data.get(dir) ?? { direct: new Map(), packages: [], local: new Set<string>() }
    data.set(dir, entry)
    return entry
  }
  const filesByDir = new Map<string, Set<string>>()
  for (const file of inv.files.keys()) {
    const dir = base(file)
    const files = filesByDir.get(dir) ?? new Set<string>()
    files.add(posix.basename(file))
    filesByDir.set(dir, files)
  }
  for (const file of inv.files.keys()) {
    if (/(^|\/)node_modules\//.test(file)) continue
    const name = posix.basename(file)
    const vendored = /^(?:(.*?)\/)??(?:\.cargo\/)?vendor\/[^/]+\/Cargo\.toml$/.exec(file)
    const installed = /^(?:(.*?)\/)??(?:(?:\.?venv|env)\/)?(?:[Ll]ib\/(?:python[\d.]+\/)?)?site-packages\/[^/]+\.(?:dist|egg)-info\/(?:METADATA|PKG-INFO)$/i.exec(file)
    const dir = base(file)
    if (vendored) parseLock(inv, file, 'cargo', lookup('cargo', vendored[1] || '.'), true)
    else if (installed) pythonMetadata(inv, file, lookup('python', installed[1] || '.'))
    else if (name === 'Cargo.toml') parseManifest(inv, file, 'cargo', lookup('cargo', dir))
    else if (name === 'Cargo.lock') parseLock(inv, file, 'cargo', lookup('cargo', dir))
    else if (name === 'cargo-metadata.json') cargoMetadata(inv, file, lookup('cargo', dir))
    else if (name === 'pyproject.toml') parseManifest(inv, file, 'python', lookup('python', dir))
    else if (/^(?:poetry\.lock|uv\.lock|pdm\.lock|pylock(?:\.[\w.-]+)?\.toml)$/.test(name)) parseLock(inv, file, 'python', lookup('python', dir))
    else if (name === 'Pipfile.lock') pipfile(inv, file, lookup('python', dir))
    else if (/^requirements[-.\w]*\.txt$/i.test(name)) requirements(inv, file, lookup('python', dir))
  }
  for (const [unit, data] of cargo) emitUnit(inv, data, 'cargo', unit)
  for (const [unit, data] of python) emitUnit(inv, data, 'python', unit)
}
