import { posix } from 'node:path'
import { base, cleanName, fields, Inventory, license, object, relativeFile, string, strongest, version, type Dict } from './dependencies-data.js'
import type { DependencyScope } from './dependencies-license.js'

type Node = {
  location: string
  data: Dict
  source: string
  installed?: { data: Dict, source: string }
  scope?: DependencyScope
  direct?: boolean
}
type Edge = { name: string, range: string, scope: DependencyScope }
const child = (pkg: string) => pkg.startsWith('node_modules/') || pkg.includes('/node_modules/')
const nameAt = (pkg: string) => pkg.split('node_modules/').at(-1) ?? ''
const marker = (data: Dict): DependencyScope => data.optional || data.devOptional ? 'optional'
  : data.dev ? 'development' : 'runtime'
const licenseOf = (data: Dict) => license(data.license ?? data.licenses)

function dependencies(data: Dict, includeDev: boolean) {
  const edges = new Map<string, Edge>()
  for (const [field, scope] of [
    ['devDependencies', 'development'], ['peerDependencies', 'runtime'], ['requires', 'runtime'],
    ['dependencies', 'runtime'], ['optionalDependencies', 'optional'],
  ] as const) {
    if (!includeDev && scope === 'development') continue
    for (const [name, range] of fields(data[field])) {
      if (!cleanName(name) || typeof range !== 'string') continue
      const peer = object(data.peerDependenciesMeta) ? data.peerDependenciesMeta[name] : null
      const optional = field === 'peerDependencies' && object(peer) && peer.optional
      edges.set(name, { name, range: version(range), scope: optional ? 'optional' : scope })
    }
  }
  return edges
}

function loadNpmLock(inv: Inventory, file: string, nodes: Map<string, Node>, roots: Map<string, Node>) {
  const parsed = inv.json(file)
  if (!parsed) return
  if (object(parsed.packages)) {
    for (const [location, data] of fields(parsed.packages)) {
      if (!object(data) || (location !== '' && !relativeFile(location))) continue
      const entry = { location, data, source: file }
      if (!child(location)) roots.set(location, entry)
      else if (!data.link && cleanName(nameAt(location))) nodes.set(location, entry)
    }
    return
  }
  const stack: [string, unknown][] = [['', parsed.dependencies]]
  while (stack.length) {
    const [parent, deps] = stack.pop()!
    for (const [name, data] of fields(deps)) {
      if (!object(data) || !cleanName(name)) continue
      const location = posix.join(parent, 'node_modules', name)
      if (location.length > 2048) { inv.warn('Truncated excessively nested npm dependency paths.'); continue }
      nodes.set(location, { location, data, source: file })
      stack.push([location, data.dependencies])
    }
  }
}

function lookup(nodes: Map<string, Node>, from: string, name: string) {
  let parent = from
  while (true) {
    const node = nodes.get(posix.join(parent, 'node_modules', name))
    if (node) return node
    if (!parent || parent === '.') return undefined
    parent = base(parent)
  }
}

function alternateLocks(inv: Inventory, file: string) {
  const source = inv.files.get(file)!
  // Yarn and pnpm do not normally include licenses. Consume identifiers only, then match
  // installed manifests by exact name and version. Never interpret YAML directives.
  const result = new Map<string, Node>()
  function add(name: string, v: string) {
    if (!cleanName(name) || version(v) === '?') return
    const key = name + '@' + v
    result.set(key, { location: key, data: { name, version: v }, source: file })
  }
  if (file.endsWith('yarn.lock')) {
    let current = ''
    for (const line of source.split(/\r?\n/)) {
      if (line && !/^\s/.test(line)) current = /^["']?((?:@[\w.-]+\/)?[\w.-]+)@/.exec(line)?.[1] ?? ''
      const value = /^\s{2}version:?\s+["']?([\w.+-]+)/.exec(line)?.[1]
      if (value && current) add(current, value)
    }
  } else {
    let packages = false
    for (const line of source.split(/\r?\n/)) {
      if (/^\S/.test(line)) packages = /^packages:/.test(line)
      if (!packages) continue
      const match = /^\s{2}['"]?\/?((?:@[\w.-]+\/)?[\w.-]+)[@/]([0-9][\w.+-]*)/.exec(line)
      if (match) add(match[1]!, match[2]!)
    }
  }
  inv.warn('Yarn/pnpm lock audit is identifier-based. Verify peer, alias and workspace resolution in the installed tree.')
  return result
}

function scanUnit(inv: Inventory, unit: string, files: string[]) {
  const roots = new Map<string, Node>()
  const nodes = new Map<string, Node>()
  const alternate: Node[] = []
  const shrink = files.find(file => file.endsWith('npm-shrinkwrap.json'))
  const jsonLock = shrink ?? files.find(file => file.endsWith('package-lock.json'))
  if (jsonLock) loadNpmLock(inv, jsonLock, nodes, roots)
  const loose = new Map<string, Node>()
  const installedByVersion = new Map<string, Node>()
  for (const file of files) {
    if (/(?:pnpm-lock\.yaml|yarn\.lock)$/.test(file)) {
      for (const node of alternateLocks(inv, file).values()) alternate.push(node)
      continue
    }
    if (posix.basename(file) !== 'package.json') continue
    const data = inv.json(file)
    if (!data) continue
    const location = posix.relative(unit, base(file))
    if (!child(location)) {
      roots.set(location, { location, data, source: file })
      continue
    }
    const node = { location, data, source: file }
    const name = string(data.name) || nameAt(location)
    installedByVersion.set(name + '@' + version(data.version), node)
    const locked = nodes.get(location)
    if (!locked) {
      if (location.includes('node_modules/.pnpm/')) loose.set(location, node)
      else nodes.set(location, node)
    } else if (version(data.version) === version(locked.data.version)) {
      locked.installed = node
    } else {
      inv.warn('Installed npm package versions differ from the lock. Check drift before distribution.')
      loose.set(location, node)
    }
  }
  const direct = new Map<string, Edge & { source: string }>()
  const unresolved = new Map<string, Edge & { source: string }>()
  const queue: Node[] = []
  const localNames = new Set([...roots.values()].map(r => string(r.data.name)).filter(Boolean))
  function visit(parent: Node, root: boolean) {
    const children = dependencies(parent.data, root)
    if (parent.installed) {
      for (const [name, edge] of dependencies(parent.installed.data, false)) {
        if (!children.has(name)) children.set(name, edge)
      }
    }
    for (const edge of children.values()) {
      const target = lookup(nodes, parent.location, edge.name)
      if (root && !localNames.has(edge.name)) {
        const old = direct.get(edge.name)
        direct.set(edge.name, { ...edge, source: parent.source, scope: strongest(old?.scope, edge.scope) })
      }
      const scope = root || parent.scope === 'runtime' ? edge.scope : parent.scope ?? 'unknown'
      if (!target) {
        // Optional peer integrations absent from the lock are not shipped transitive packages.
        if (!root && edge.scope !== 'optional' && !localNames.has(edge.name)) {
          const key = edge.name + '@' + edge.range
          const old = unresolved.get(key)
          unresolved.set(key, { ...edge, source: parent.source, scope: strongest(old?.scope, scope) })
        }
        continue
      }
      if (root && /^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?$/i.test(edge.range) && version(target.data.version) !== edge.range) {
        inv.warn('A pinned npm dependency differs from its resolved version. Review the manifest and regenerate the lock.')
        inv.add({ ecosystem: 'npm', unit, name: edge.name, version: edge.range, source: parent.source,
          license: null, direct: true, scope })
      }
      if (root) target.direct = true
      const next = strongest(target.scope, scope)
      if (target.scope !== next) { target.scope = next; queue.push(target) }
    }
  }
  for (const root of roots.values()) visit(root, true)
  for (let i = 0; i < queue.length; i++) visit(queue[i]!, false)

  const matched = new Set<string>()
  function record(node: Node, alt: boolean) {
    const alias = nameAt(node.location)
    const name = string(node.data.name) || alias
    const edge = direct.get(name) ?? direct.get(alias)
    const v = version(node.data.version)
    const installed = node.installed ?? (alt ? installedByVersion.get(name + '@' + v) : undefined)
    const isDirect = !!node.direct || (alt && !!edge)
    if (isDirect) { matched.add(alias); matched.add(name) }
    const scope = node.scope ?? (alt ? edge?.scope ?? 'unknown' : marker(node.data))
    const info = { ecosystem: 'npm' as const, unit, name, version: v, scope, direct: isDirect }
    inv.add({ ...info, source: node.source, license: licenseOf(node.data) })
    if (installed) inv.add({ ...info, source: installed.source, license: licenseOf(installed.data) })
  }
  for (const node of nodes.values()) record(node, false)
  for (const node of alternate) record(node, true)
  for (const node of loose.values()) record(node, true)
  for (const edge of direct.values()) {
    if (matched.has(edge.name)) continue
    inv.add({ ecosystem: 'npm', name: edge.name, version: edge.range, license: null, source: edge.source,
      scope: edge.scope, direct: true, unit })
  }
  for (const edge of unresolved.values()) {
    if (!direct.has(edge.name)) inv.add({ ecosystem: 'npm', name: edge.name, version: edge.range, license: null,
      source: edge.source, scope: edge.scope, direct: false, unit })
  }
}

export function scanNpm(inv: Inventory) {
  const packages: string[] = []
  const locks = new Set<string>()
  const manifests = new Set<string>()
  for (const file of inv.files.keys()) {
    if (posix.basename(file) === 'package.json') {
      packages.push(file)
      if (!child(file)) manifests.add(base(file))
    } else if (!child(file) && /^(?:npm-shrinkwrap\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(posix.basename(file))) {
      locks.add(base(file))
      packages.push(file)
    }
  }
  const groups = new Map<string, string[]>()
  for (const file of packages) {
    let unit = base(file)
    let nearest: string | undefined
    while (!locks.has(unit)) {
      if (manifests.has(unit)) nearest ??= unit
      if (unit === '.') { unit = nearest ?? '.'; break }
      unit = base(unit)
    }
    const group = groups.get(unit) ?? []
    group.push(file)
    groups.set(unit, group)
  }
  for (const [unit, files] of groups) scanUnit(inv, unit, files)
}
