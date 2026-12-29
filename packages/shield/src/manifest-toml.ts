import {
  addFields, addStrings, asString, keyPart, patch, replaceField, stringItems, tomlTables,
  type Edit, type Field, type Table,
} from './toml.js'
import type { LicenseCheck } from './manifest.js'

function direct(tables: Table[], path: string[]) {
  const matches = tables.filter(t => t.path.length === path.length && t.path.every((k, i) => path[i] === k))
  if (matches.length > 1 || matches[0]?.array) throw Error('Ambiguous manifest table')
  return matches[0]
}

function field(table: Table, key: string, dotted = false) {
  const matches = table.fields.filter(f => f.path[0] === key)
  if (matches.length > 1 || (!dotted && matches[0] && matches[0].path.length !== 1)) {
    throw Error('Duplicate or ambiguous licensing fields')
  }
  return matches[0]
}

function oneString(f: Field) {
  if (f.value.length !== 1) throw Error('Expected a single string value')
  return asString(f.value[0]!)
}

function inlinePair(f: Field) {
  const [open, key, eq, value, close] = f.value
  if (f.value.length !== 5 || open?.raw !== '{' || eq?.raw !== '=' || close?.raw !== '}') {
    throw Error('Review the inline license table before converting it.')
  }
  return { key: keyPart(key!), value: value! }
}

function failOnAliases(tables: Table[], name: string, keys: string[]) {
  if (tables[0]?.fields.some(f => f.path[0] === name) || tables.some(t =>
    t.path[0] === name && t.path[1] !== undefined && keys.includes(t.path[1]))) {
    throw Error('Use a single explicit [' + name + '] table for licensing fields.')
  }
}

/** undefined means continue to the parent. null stops at an unresolved workspace. */
export function cargoWorkspaceLicense(text: string): string | null | undefined {
  try {
    const tables = tomlTables(text.replace(/^\uFEFF/, ''))
    if (!tables.some(t => t.path[0] === 'workspace') && !tables[0]?.fields.some(f => f.path[0] === 'workspace')) {
      return undefined
    }
    const licenses = tables.flatMap(t => t.fields.filter(f => {
      const path = [...t.path, ...f.path]
      return path.length === 3 && path[0] === 'workspace' && path[1] === 'package' && path[2] === 'license'
    }))
    return licenses.length === 1 ? oneString(licenses[0]!) : null
  } catch { return null }
}

function cargoField(table: Table, name: string, warnings: string[], check?: LicenseCheck) {
  const f = field(table, name, true)
  if (!f) return
  const inline = f.value[0]?.raw === '{'
  if (!inline && f.path.length === 1) {
    const value = oneString(f)
    check?.(name === 'license' ? 'expression' : 'file', value)
    return f
  }
  const pair = inline ? inlinePair(f) : { key: f.path[1], value: f.value[0]! }
  if (pair.key !== 'workspace' || pair.value.raw !== 'true' ||
      (inline ? f.path.length !== 1 : f.path.length !== 2 || f.value.length !== 1)) {
    throw Error('Review ambiguous Cargo workspace inheritance before converting this package.')
  }
  // A custom workspace path need not point at the nearest Cargo ancestor.
  check?.('workspace', field(table, 'workspace') ? '' : name)
  warnings.push('This package will use its own license-file. The inherited ' + name + ' and other members stay unchanged in the workspace.')
  return f
}

export function cargoManifest(text: string, path: string, warnings: string[], eol: string, check?: LicenseCheck) {
  const tables = tomlTables(text)
  failOnAliases(tables, 'package', ['license', 'license-file'])
  const target = direct(tables, ['package'])
  const workspace = direct(tables, ['workspace'])
  const inherited = direct(tables, ['workspace', 'package'])
  // Cargo resolves inherited files from the workspace root. Replacing the
  // file here could relicense unselected members even in a virtual manifest.
  const share = inherited && field(inherited, 'license-file')
  if (share && oneString(share).replace(/^(?:\.\/)+/, '').toLowerCase() === path.toLowerCase()) {
    throw Error('Shared workspace license-file would change other members. Select a package directory and preserve the workspace LICENSE.')
  }
  if (workspace?.fields.some(f => f.path[0] === 'package' && (f.path.length === 1 || f.path[1] === 'license-file')) ||
      tables[0]?.fields.some(f => f.path[0] === 'workspace' && f.path[1] === 'package' && f.path[2] === 'license-file')) {
    throw Error('Review inline workspace.package licensing before replacing a shared LICENSE.')
  }
  if (!target) {
    if (!workspace) throw Error('Missing [package] in Cargo manifest')
    warnings.push('Virtual Cargo workspace. Inspect and migrate each publishable member separately.')
    return text
  }
  if (inherited?.fields.some(f => ['license', 'license-file'].includes(f.path[0]!))) {
    warnings.push('Workspace licensing defaults are unchanged. Verify the intended members separately.')
  }
  const license = cargoField(target, 'license', warnings, check)
  const file = cargoField(target, 'license-file', warnings, check)
  const edits: Edit[] = []
  const encoded = JSON.stringify(path)
  const main = file ?? license
  if (!main) edits.push(...addFields(text, target, ['license-file = ' + encoded], eol))
  else {
    if (main !== file || main.path.length > 1) {
      edits.push({ from: main.start, to: main.key.at(-1)!.end, data: 'license-file' })
    }
    if (main.value.length !== 1 || main.path.length > 1 || oneString(main) !== path) {
      edits.push(replaceField(main, encoded))
    }
  }
  if (license && file) {
    const start = text.lastIndexOf('\n', license.start - 1) + 1
    const lf = text.indexOf('\n', license.end)
    const end = lf < 0 ? text.length : lf
    // Keep an existing trailing comment as a standalone comment.
    const comment = text.slice(license.end, end).indexOf('#')
    edits.push(comment < 0
      ? { from: start, to: lf < 0 ? end : end + 1, data: '' }
      : { from: license.start, to: license.end + comment, data: '' })
  }
  return patch(text, edits)
}

// Minimum PEP 639 backend versions, from PyPA's writing-pyproject-toml guide.
const backends: Record<string, [string, string]> = {
  'setuptools.build_meta': ['setuptools', '77.0.3'],
  'hatchling.build': ['hatchling', '1.27.0'],
  'flit_core.buildapi': ['flit-core', '3.12'],
  'pdm.backend': ['pdm-backend', '2.4.0'],
  'poetry.core.masonry.api': ['poetry-core', '2.2.0'],
  uv_build: ['uv-build', '0.7.19'],
}
function compare(a: string, b: string) {
  const aa = a.split('.').map(Number)
  const bb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    const diff = (aa[i] ?? 0) - (bb[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

function checkBackend(tables: Table[], warnings: string[]) {
  const build = direct(tables, ['build-system'])
  const backend = build && field(build, 'build-backend')
  const name = backend ? oneString(backend) : ''
  if (!build || !Object.hasOwn(backends, name)) {
    warnings.push('Unverified Python backend. Check PEP 639 support and the built wheel and sdist before publishing.')
    return
  }
  const [pkg, minimum] = backends[name]!
  const requires = field(build, 'requires')
  let bounded = false
  for (const requirement of requires ? stringItems(requires) : []) {
    const raw = requirement.text
    const match = /^([\w.-]+)(?:\[[^\]]*\])?\s*(.*)$/.exec(raw.trim())
    if (match?.[1]?.toLowerCase().replace(/[-_.]+/g, '-') !== pkg) continue
    // Conditional requirements and direct URLs cannot guarantee a backend version.
    if (raw.includes(';') || raw.includes('@')) continue
    for (const range of match[2]!.matchAll(/(>=|<=|==|~=|<|>)\s*(\d+(?:\.\d+)*)(\.\*)?/g)) {
      const op = range[1]!
      const version = range[2]!
      const diff = compare(version, minimum)
      const prefix = version.split('.')
      let excluded = (op === '<' && diff <= 0) || (op === '<=' && diff < 0)
      if (op === '==' && !range[3]) excluded = diff < 0
      if ((op === '==' && range[3]) || op === '~=') {
        if (op === '~=') prefix.pop()
        if (prefix.length) {
          prefix[prefix.length - 1] = String(Number(prefix.at(-1)) + 1)
          excluded = compare(prefix.join('.'), minimum) <= 0
        }
      }
      if (excluded) throw Error('PEP 639 requires ' + pkg + ' >= ' + minimum + '. Review the backend pin first.')
      if (diff >= 0 && ['>', '>=', '==', '~='].includes(op)) bounded = true
    }
  }
  if (!bounded) warnings.push('Verify that the resolved ' + pkg + ' version is at least ' + minimum + ' for PEP 639.')
}

function pyLegacy(tables: Table[], name: string, fields: string[]) {
  for (const table of tables) {
    for (const entry of table.fields) {
      const path = [...table.path, ...entry.path]
      if (path[0] === 'tool' && path[1] === name && path[2] && fields.includes(path[2])) {
        throw Error('Review legacy [tool.' + name + '] licensing fields before enabling PEP 639.')
      }
    }
  }
}

export function pythonManifest(text: string, path: string, spdx: string, warnings: string[], eol: string, check?: LicenseCheck) {
  const tables = tomlTables(text)
  failOnAliases(tables, 'project', ['license', 'license-files', 'dynamic', 'classifiers'])
  const target = direct(tables, ['project'])
  if (!target) {
    if (direct(tables, ['build-system']) || direct(tables, ['tool', 'poetry'])) {
      throw Error('Legacy Python metadata. Add a [project] table and review the backend first.')
    }
    warnings.push('No [project] table. Tool-only Python configuration left unchanged.')
    return text
  }
  const dynamic = field(target, 'dynamic')
  if (dynamic && stringItems(dynamic).some(i => ['license', 'license-files', 'classifiers'].includes(i.text))) {
    throw Error('Dynamic Python licensing metadata needs review before static PEP 639 fields are added.')
  }
  const classifiers = field(target, 'classifiers')
  if (classifiers && stringItems(classifiers).some(i => /^License\s*::/i.test(i.text.trim()))) {
    throw Error('Remove or review legacy License classifiers before adding a PEP 639 expression.')
  }
  pyLegacy(tables, 'setuptools', ['license-files', 'license_files'])
  pyLegacy(tables, 'poetry', ['license', 'license-files'])
  pyLegacy(tables, 'flit', ['metadata'])
  checkBackend(tables, warnings)
  const add: string[] = []
  const edits: Edit[] = []
  const legacy: string[] = []
  const license = field(target, 'license', true)
  if (!license) add.push('license = ' + JSON.stringify(spdx))
  else if (license.value[0]?.raw === '{' || license.path.length > 1) {
    const inline = license.value[0]?.raw === '{'
    if (inline ? license.path.length !== 1 : license.path.length !== 2 || license.value.length !== 1) {
      throw Error('Review the legacy Python license value before upgrading.')
    }
    const pair = inline ? inlinePair(license) : { key: license.path[1], value: license.value[0]! }
    if (pair.key !== 'file' && pair.key !== 'text') throw Error('Unknown legacy Python license declaration')
    const old = asString(pair.value)
    check?.(pair.key === 'file' ? 'file' : 'expression', old)
    if (pair.key === 'file') {
      if (!old || /^(?:[a-z]:|\/)/i.test(old) || /[\\*?[\]]/.test(old) || old.split('/').includes('..')) {
        throw Error('Review the legacy Python license file path before adding it to license-files.')
      }
      legacy.push(old)
    }
    warnings.push('Converting legacy Python license metadata. Review the original notice and built distributions.')
    if (!inline) edits.push({ from: license.start, to: license.key.at(-1)!.end, data: 'license' })
    edits.push(replaceField(license, JSON.stringify(spdx)))
  } else {
    const value = oneString(license)
    check?.('expression', value)
    if (value !== spdx) edits.push(replaceField(license, JSON.stringify(spdx)))
  }
  const files = field(target, 'license-files')
  const required = [...new Set([...legacy, path])]
  if (files) {
    for (const { text: pattern } of stringItems(files)) {
      if (!pattern || /^(?:[a-z]:|\/)/i.test(pattern) || pattern.includes('\\') || pattern.split('/').includes('..')) {
        throw Error('Review unsafe Python license-files patterns before updating this package.')
      }
    }
    edits.push(...addStrings(text, files, required, eol))
  }
  else add.push('license-files = [' + required.map(x => JSON.stringify(x)).join(', ') + ']')
  edits.push(...addFields(text, target, add, eol))
  return patch(text, edits)
}
