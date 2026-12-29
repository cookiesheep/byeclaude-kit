import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { assessLicense, auditDependencies, auditDependencyFiles, compareDependencies, isDependencyFile } from '../packages/shield/src/dependencies.js'

function scan(files: Record<string, unknown>) {
  return auditDependencyFiles(new Map(Object.entries(files).map(([path, data]) =>
    [path, typeof data === 'string' ? data : JSON.stringify(data)])))
}

describe('SPDX and distribution screening', () => {
  it.each([
    ['GPL-3.0-or-later', 'high'], ['AGPL-3.0-only', 'high'], ['GPL-2.0+', 'high'], ['LGPL-2.1-only', 'review'],
    ['(MIT OR Apache-2.0)', 'low'], ['MIT OR AGPL-3.0-only', 'review'], ['MIT AND GPL-3.0-only', 'high'],
    ['GPL-2.0-only WITH Classpath-exception-2.0', 'review'], ['GPL-2.0-only WITH Classpath-exception-2.0 AND AGPL-3.0-only', 'high'],
    ['(MIT OR GPL-2.0-only) AND AGPL-3.0-only', 'high'], ['MIT OR GPL-2.0-only AND AGPL-3.0-only', 'review'],
    ['GPL-2.0-only OR AGPL-3.0-or-later', 'high'], ['Apache-2.0 AND LicenseRef-Project', 'unknown'],
    ['LicenseRef-Project', 'unknown'], ['GPL-3.0-only OR', 'review'], ['(MIT', 'unknown'], [null, 'unknown'],
    ['UNLICENSED', 'review'], ['GNU Affero General Public License v3', 'high'],
    ['('.repeat(50) + 'MIT' + ')'.repeat(50), 'unknown'],
  ] as const)('grades %s as %s', (expression, expected) => expect(assessLicense(expression).severity).toBe(expected))
  it('downgrades strong copyleft for optional and development scope, not for runtime', () => {
    for (const scope of ['optional', 'development'] as const) expect(assessLicense('GPL-2.0', scope).severity).toBe('review')
    expect(assessLicense('GPL-2.0', 'runtime').severity).toBe('high')
  })
  it('keeps distribution channels separate from dependency counts', () => {
    const report = scan({})
    expect(report.channels.map(c => [c.name, c.severity])).toEqual([['Debian main', 'high'], ['Fedora', 'high'], ['CRAN', 'review']])
    expect(report.summary).toEqual({ low: 0, high: 0, review: 0, unknown: 0 })
    expect(report.channels.every(c => c.url.startsWith('https://'))).toBe(true)
  })
})

describe('Node releases', () => {
  it('handles workspaces, optional and dev packages, nested scoped versions and root-hoisted transitive dependencies', () => {
    const report = scan({
      'package.json': { name: 'root', dependencies: { runner: '1', pkg: '*' }, devDependencies: { build: '1' } },
      'apps/a/package.json': { name: 'pkg', dependencies: { '@test/lib': '2' }, optionalDependencies: { plug: '1' } },
      'package-lock.json': { lockfileVersion: 3, packages: {
        '': {}, 'apps/a': { name: 'pkg' }, 'node_modules/pkg': { link: true, resolved: 'apps/a' },
        'node_modules/runner': { version: '1', license: 'MIT', dependencies: { '@test/lib': '1', leaf: '1' } },
        'node_modules/runner/node_modules/@test/lib': { version: '1', license: 'GPL-3.0' },
        'node_modules/@test/lib': { version: '2', license: 'BSD-3-Clause' },
        'node_modules/plug': { version: '1', license: 'AGPL-3.0-only', optional: true },
        'node_modules/build': { version: '1', license: 'ISC', dev: true, dependencies: { helper: '1', leaf: '1' } },
        'node_modules/helper': { version: '1', license: 'GPL-2.0' },
        'node_modules/leaf': { version: '1', license: 'AGPL-3.0' },
      } },
    })
    const all = report.dependencies
    expect(all).toHaveLength(7)
    expect(all).toContainEqual(expect.objectContaining({ name: '@test/lib', direct: false, scope: 'runtime', version: '1', severity: 'high' }))
    expect(all).toContainEqual(expect.objectContaining({ name: '@test/lib', direct: true, scope: 'runtime', version: '2', severity: 'low' }))
    expect(all).toContainEqual(expect.objectContaining({ name: 'helper', direct: false, scope: 'development', severity: 'review' }))
    expect(all).toContainEqual(expect.objectContaining({ name: 'leaf', direct: false, scope: 'runtime', severity: 'high' }))
    expect(all).toContainEqual(expect.objectContaining({ name: 'plug', direct: true, scope: 'optional', severity: 'review' }))
    expect(report.summary).toEqual({ high: 2, review: 2, low: 3, unknown: 0 })
  })
  it('walks legacy v1 JSON and enriches license data with installed manifests', () => {
    const report = scan({
      'package.json': { dependencies: { app: '1' } },
      'npm-shrinkwrap.json': { lockfileVersion: 1, dependencies: {
        app: { version: '1', requires: { nested: '3' }, dependencies: { nested: { version: '3' } } },
      } },
      'node_modules/app/node_modules/nested/package.json': { name: 'nested', version: '3', license: { type: 'AGPL-3.0-only' } },
    })
    expect(report.summary).toMatchObject({ high: 1, unknown: 1 })
    expect(report.dependencies.find(dep => dep.name === 'nested')).toMatchObject({ direct: false, license: 'AGPL-3.0-only' })
  })
  it('detects conflicting installed and locked licenses and extra versions without hiding the higher risk', () => {
    const report = scan({
      'package-lock.json': { packages: {
        'node_modules/diff': { version: '1', license: 'GPL-3.0-only' }, 'node_modules/older': { version: '1', license: 'MIT' },
      } },
      'node_modules/diff/package.json': { name: 'diff', version: '1', license: 'MIT' },
      'node_modules/older/package.json': { name: 'older', version: '2', license: 'AGPL-3.0-only' },
    })
    expect(report.dependencies.find(dep => dep.name === 'diff')?.reason).toMatch(/Conflicting/)
    expect(report.dependencies.filter(dep => dep.name === 'older')).toHaveLength(2)
    expect(report.summary.high).toBe(2)
    expect(report.warnings.join(' ')).toMatch(/differ/)
  })
  it('supports pnpm and yarn resolutions, labels evidence gaps and preserves release units', () => {
    const report = scan({
      'pn/pnpm-lock.yaml': "packages:\n  '@scope/item@1.4.5':\n    resolution: {}\n  old@0.2.0(peer@6.0.0):\n    resolution: {}",
      'pn/package.json': { dependencies: { '@scope/item': '^1' } },
      'pn/node_modules/.pnpm/thing/node_modules/@scope/item/package.json': { name: '@scope/item', version: '1.4.5', license: 'MIT' },
      'classic/yarn.lock': '"pkg@^2.0":\n  version "2.0.1"\n',
      'berry/yarn.lock': '"pkg@npm:^3":\n  version: 3.1.0\n',
    })
    expect(report.dependencies).toHaveLength(4)
    expect(report.dependencies.find(item => item.name === '@scope/item')).toMatchObject({ unit: 'pn', severity: 'low', direct: true })
    expect(report.summary.unknown).toBe(3)
    expect(report.warnings.join(' ')).toMatch(/Yarn/)
  })
  it('flags stale direct pins and unresolved transitive metadata even with a partial installed tree', () => {
    const report = scan({
      'package.json': { dependencies: { tool: '2.1.0' } },
      'package-lock.json': { packages: { 'node_modules/tool': {
        version: '2.0.1', license: 'MIT', dependencies: { absent: '^1' },
      } } },
    })
    expect(report.dependencies.find(dep => dep.version === '2.1.0')).toMatchObject({ severity: 'unknown', direct: true })
    expect(report.dependencies.find(dep => dep.name === 'absent')).toMatchObject({ severity: 'unknown', direct: false })
    expect(report.warnings.join(' ')).toContain('pinned')
  })
  it('excludes operational hooks, remote registry URLs and malformed declarations from the output', () => {
    const report = scan({
      'package.json': { name: 'app', scripts: { install: 'never-run-fixture' }, dependencies: { a: 'git+ssh://example.org/fixture' } },
      'package-lock.json': '{"packages":',
      'node_modules/fault/package.json': { name: 'fault', license: 'SEE LICENSE IN notices.txt', version: 'file:../private' },
      '../package.json': { dependencies: { ignored: '1' } },
    })
    expect(report.summary.unknown).toBe(2)
    expect(JSON.stringify(report)).not.toMatch(/never-run-fixture|example\.org|private|ignored/)
    expect(report.warnings.join(' ')).toMatch(/Invalid JSON/)
  })
})

describe('Cargo and Python', () => {
  it('uses Cargo.lock for pinned edges and vendored manifests for exact license evidence', () => {
    const report = scan({
      'Cargo.toml': '[package]\nname="project"\n[dependencies]\nshort = { package = "long-name", version = "2" }\n[dev-dependencies.tool]\nversion = "1"',
      'Cargo.lock': [
        '[[package]]', 'name="project"', 'version="1.0.0"',
        '[[package]]', 'name="long-name"', 'version="2.0.0"', 'dependencies = [\n "child 4.0.0", # a comment\n]',
        '[[package]]', 'name="child"', 'version="4.0.0"',
        '[[package]]', 'name="tool"', 'version="1.2.0"',
      ].join('\n'),
      'vendor/long-name/Cargo.toml': '[package]\nname = "long-name"\nversion = "2.0.0"\nlicense = "MIT OR Apache-2.0"',
      'vendor/child/Cargo.toml': '[package]\nname = "child"\nversion = "4.0.0"\nlicense = "GPL-3.0-only"',
    })
    expect(report.dependencies).toHaveLength(3)
    expect(report.dependencies.find(x => x.name === 'child')).toMatchObject({ scope: 'runtime', direct: false, severity: 'high' })
    expect(report.dependencies.find(x => x.name === 'long-name')).toMatchObject({ scope: 'runtime', direct: true, severity: 'low' })
    expect(report.dependencies.find(x => x.name === 'tool')).toMatchObject({ scope: 'development', direct: true, severity: 'unknown' })
  })
  it('uses an optional local Cargo metadata snapshot and never resolves external manifest paths', () => {
    const report = scan({ 'crate/cargo-metadata.json': { workspace_members: ['member'], packages: [
      { id: 'member', name: 'workspace', dependencies: [{ name: 'archive', kind: 'build' }] },
      { name: 'archive', version: '1.2.3', license: 'AGPL-3.0-only', manifest_path: 'outside-path' },
    ] } })
    expect(report.dependencies).toEqual([expect.objectContaining({ unit: 'crate', name: 'archive', severity: 'review', direct: true })])
    expect(JSON.stringify(report)).not.toContain('outside-path')
  })
  it('reads PEP 639 metadata, direct requirements, optional groups, uv resolutions and transitive licenses', () => {
    const report = scan({
      'pyproject.toml': '[project]\nname="suite"\ndependencies = [ "Foo_Bar[ext]>=1", "Missing" ]\n[project.optional-dependencies]\nextra=["extra"]\n[dependency-groups]\ntest=["pytest"]',
      'uv.lock': '[[package]]\nname="foo-bar"\nversion="1.2"\ndependencies = [{ name = "child" }]\n[[package]]\nname="child"\nversion="1.0"',
      '.venv/lib/python3.13/site-packages/foo_bar-1.2.dist-info/METADATA': 'Name: Foo_Bar\nVersion: 1.2\nLicense-Expression: MIT\nRequires-Dist: child>=1\n\nignored',
      '.venv/lib/python3.13/site-packages/child-1.0.dist-info/METADATA': 'Name: child\nVersion: 1.0\nLicense-Expression: AGPL-3.0-only\n',
    })
    expect(report.dependencies).toHaveLength(5)
    expect(report.dependencies.find(x => x.name === 'child')).toMatchObject({ scope: 'runtime', direct: false, severity: 'high' })
    expect(report.dependencies.find(x => x.name === 'foo-bar')).toMatchObject({ license: 'MIT', direct: true })
    expect(report.dependencies.find(x => x.name === 'pytest')).toMatchObject({ scope: 'development', direct: true })
    expect(report.dependencies.find(x => x.name === 'extra')).toMatchObject({ scope: 'optional', direct: true })
  })
  it('handles Windows metadata, poetry, pinned requirements and multiple Python lock dialects', () => {
    const report = scan({
      'p/requirements.txt': 'tiny==1.0\n# ignored',
      'p/venv/Lib/site-packages/tiny-1.0.dist-info/METADATA': 'Name: tiny\r\nVersion: 1.0\r\nLicense: LGPL-3.0-only\r\n',
      'p/pylock.toml': '[[packages]]\nname="tiny"\nversion="1.0"',
      'cli/pyproject.toml': '[tool.poetry.dependencies]\npython="^3.11"\nmod = "^2"',
      'cli/poetry.lock': '[[package]]\nname = "mod"\nversion="2.0"\nlicense="MIT"',
      'tool/Pipfile.lock': { develop: { build: { version: '==7.0', license: 'GPL-2.0-only' } } },
    })
    expect(report.dependencies.find(x => x.name === 'tiny')).toMatchObject({ severity: 'review', direct: true, unit: 'p' })
    expect(report.dependencies.find(x => x.name === 'mod')).toMatchObject({ severity: 'low', direct: true })
    expect(report.dependencies.find(x => x.name === 'build')).toMatchObject({ severity: 'review', scope: 'development' })
    expect(report.dependencies).toHaveLength(3)
  })
  it('resolves installed metadata at a root without lockfiles and never treats Python or Cargo roots as dependencies', () => {
    const report = scan({
      'requirements.txt': 'tiny==1.0',
      '.venv/Lib/site-packages/tiny-1.0.dist-info/METADATA': 'Name: tiny\nVersion: 1.0\nLicense-Expression: GPL-3.0-only\n',
      'Cargo.toml': '[package]\nname = "demo"\n[dependencies]\ncomp = "1.0"',
      '.cargo/vendor/comp/Cargo.toml': '[package]\nname = "comp"\nlicense = "LGPL-3.0-only"\nversion = "1.0"',
    })
    expect(report.dependencies).toHaveLength(2)
    expect(report.dependencies.every(x => x.direct && x.unit === '.')).toBe(true)
    expect(report.summary).toMatchObject({ high: 1, review: 1 })
  })
})

describe('offline git comparison', () => {
  it('compares matching versions before drift and excludes unchanged risks', () => {
    const before = scan({ 'package-lock.json': { packages: {
      'node_modules/stable': { version: '1', license: 'GPL-2.0' },
      'node_modules/dep': { version: '3', license: 'MIT' },
      'node_modules/a/node_modules/dep': { version: '2', license: 'MIT' },
      'node_modules/gone': { version: '1' },
    } } })
    const after = scan({ 'package-lock.json': { packages: {
      'node_modules/stable': { version: '1', license: 'GPL-2.0' },
      'node_modules/dep': { version: '4', license: 'AGPL-3.0-only' },
      'node_modules/a/node_modules/dep': { version: '2', license: 'MIT' },
      'node_modules/new': { version: '1' },
    } } })
    const delta = compareDependencies(before, after)
    expect(delta.changed.map(x => [x.before.version, x.after.version])).toEqual([['3', '4']])
    expect(delta.added.map(x => x.name)).toEqual(['new'])
    expect(delta.removed.map(x => x.name)).toEqual(['gone'])
    expect(delta.risks.map(x => x.name).sort()).toEqual(['dep', 'new'])
    expect(compareDependencies(after, after).risks).toEqual([])
  })
  it('identifies same-version license drift and changes in the distribution scope', () => {
    const report = (license: string, dev: boolean) => scan({
      'package-lock.json': { packages: { 'node_modules/a': { version: '1', license, dev } } },
    })
    const a = report('MIT', true), b = report('GPL-3.0', true), c = report('GPL-3.0', false)
    expect(compareDependencies(a, b).risks[0]?.severity).toBe('review')
    expect(compareDependencies(b, c).risks[0]?.severity).toBe('high')
    expect(compareDependencies(c, a).risks).toHaveLength(0)
  })
  it('matches safe dependency paths and ignores source files, caches and traversal', () => {
    for (const path of ['package-lock.json', 'app\\pyproject.toml', 'app/Cargo.toml', 'bin/requirements-dev.txt']) {
      expect(isDependencyFile(path)).toBe(true)
    }
    for (const path of ['/package.json', 'a/../package.json', '.git/package.json', 'dist/package.json', 'node_modules/pkg/docs/package.json']) {
      expect(isDependencyFile(path)).toBe(false)
    }
  })
  it('reads real directory trees without invoking package scripts or requiring installation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dependency-'))
    try {
      for (const [path, data] of Object.entries({
        'package.json': { dependencies: { fixture: '1.0.0' } },
        'node_modules/fixture/package.json': { name: 'fixture', license: 'GPL-2.0', version: '1.0.0' },
        'dist/package.json': { dependencies: { ignored: '1.0.0' } },
      })) {
        const file = join(dir, path)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify(data))
      }
      expect(auditDependencies(dir).summary.high).toBe(1)
      expect(auditDependencies(dir, { installed: false }).summary.unknown).toBe(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
