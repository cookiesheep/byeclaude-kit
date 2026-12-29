import { beforeEach, afterEach, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveHomes, type Homes } from '../packages/core/src/paths.js'
import { revert } from '../packages/core/src/migrate.js'
import { HEADER, licenseText, verifyLicense, planShield, shield } from '../packages/shield/src/index.js'

let homes: Homes
const original = readFileSync('LICENSE', 'utf8').replace('cookiesheep', 'Project Team')
const settings = { holder: 'Project Team', confirmRights: true, dryRun: false }
function file(name: string, text: string) {
  const path = join(homes.project, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const read = (n: string) => readFileSync(join(homes.project, n), 'utf8')
function bytes() {
  const pairs = readdirSync(homes.project, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => join(e.parentPath, e.name)).filter(path => !relative(homes.project, path).startsWith('.git'))
  return new Map(pairs.map(path => [path, readFileSync(path)]))
}
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'mixed-license-'))
  homes = resolveHomes({ env: {}, home, project: join(home, 'repository') })
  mkdirSync(homes.project)
})
afterEach(() => rmSync(homes.home, { recursive: true, force: true, maxRetries: 5 }))

it.each(['_org/valid', '-team/repo', 'team-/package', 'valid/..'])('rejects badge slugs the verifier cannot accept %s', repo => {
  file('README.md', '# Fixture\n')
  expect(() => planShield({ homes, ...settings, badge: { base: 'https://example.org', repo } })).toThrow(/owner/)
})

it('isolates a nested release, handles all manifests and the edge suite, repeats cleanly and undoes every byte', async () => {
  file('old/legacy.js', 'old\n')
  file('LICENSE', original)
  file('README.md', '# Mixed repository\r\n\r\nInfo\r\n')
  file('core/src/app.ts', '\uFEFF#!/usr/bin/env node\r\nexport const a=1\r\n')
  file('core/src/editor.py', '# coding: utf-8\nprint("Hello")\n')
  file('core/src/third.js', '// Copyright (c) 2020 Another team\nexport const v = 0')
  file('core/vendor/library.c', 'int main(void){}')
  file('core/third_party/lib/foreign.h', '#define NONE 1')
  file('core/dependency/LICENSE', 'Private third party notice')
  file('core/dependency/app.ts', 'export const third = true')
  file('core/package.json', '{"name":"demo","version":"0.1.0","license":"MIT"}\n')
  file('core/Cargo.toml', '[package]\nname = "demo"\nversion = "0.1.0"\nlicense = "MIT" # keep\n')
  file('core/pyproject.toml', '[project]\nname = "demo"\nversion = "0.1.0"\nlicense-files = ["NOTICE"]\n')
  file('core/Dockerfile', 'FROM scratch\n')
  file('site/robots.txt', 'User-agent: Other\nDisallow: /cache/\n')
  const before = bytes()
  const opts = { homes, ...settings, scope: 'core', site: 'site',
    badge: { base: 'https://observatory.example.org', repo: 'demo/project' } }
  const preview = await shield({ ...opts, dryRun: true })
  expect(preview.blockers).toEqual([])
  expect(preview.changed).toBeGreaterThan(10)
  expect(bytes()).toEqual(before)
  const report = await shield(opts)
  expect(report.blockers).toEqual([])
  expect(report.verifiedLines).toBe(4)
  expect(report.stats).toMatchObject({ added: 2, manifests: 4 })
  expect(read('LICENSE')).toEqual(original)
  expect(verifyLicense(read('core/LICENSE'))).toBe(true)
  expect(read('core/src/app.ts')).toContain(HEADER[1])
  expect(read('core/vendor/library.c')).not.toContain('SPDX')
  expect(read('core/src/third.js')).not.toContain('SPDX')
  expect(read('core/dependency/app.ts')).not.toContain('SPDX')
  expect(read('core/third_party/lib/foreign.h')).not.toContain('SPDX')
  expect(read('core/Cargo.toml')).toContain('license-file')
  expect(read('core/Cargo.toml')).toContain('# keep')
  expect(read('core/pyproject.toml')).toContain('NOTICE')
  expect(read('core/pyproject.toml')).toContain('"LICENSE"')
  expect(read('core/Dockerfile')).toContain('org.opencontainers.image.licenses')
  expect(read('site/robots.txt')).toContain('User-agent: ClaudeBot')
  expect(read('site/robots.txt')).toContain('Other')
  expect(read('README.md')).toContain('/v1/badge/demo/project.svg')
  expect(read('README.md')).toContain('<!-- byeclaude-kit-license: core%2FLICENSE -->')
  const again = await shield(opts)
  expect(again.blockers).toEqual([])
  expect(again.changed).toBe(0)
  expect(again.verifiedLines).toBe(4)
  expect((await shield({ ...opts, check: true })).compliant).toBe(true)
  await revert(homes, { id: report.id!, dryRun: false })
  expect(bytes()).toEqual(before)
})

it('counts contributors by git history within each scope and protects unconfirmed rights', async () => {
  const git = (...args: string[]) => execFileSync('git', ['-C', homes.project, ...args], { stdio: 'pipe' })
  const commit = (name: string) => {
    git('add', '--', '.')
    execFileSync(process.execPath, [resolve('scripts/scan-staged.mjs')], { cwd: homes.project, stdio: 'pipe' })
    git('-c', 'user.name=' + name, '-c', 'user.email=' + name + '@example.invalid',
      '-c', 'commit.gpgSign=false', 'commit', '-m', 'test(fixture): assign synthetic ownership')
  }
  git('init', '-q')
  file('LICENSE', original)
  file('old/library.js', 'old')
  commit('old')
  file('core/app.js', 'new')
  file('.gitignore', 'scratch-file.js\n')
  file('core/scratch-file.js', 'local')
  commit('team')
  const all = await shield({ homes, ...settings })
  expect(all.rights.contributors).toBe(2)
  expect(all.blockers.length).toBeGreaterThan(0)
  expect(all.dryRun).toBe(true)
  expect(read('LICENSE')).toEqual(original)
  const core = await shield({ homes, scope: 'core', ...settings })
  expect(core.rights.contributors).toBe(1)
  expect(core.blockers).toEqual([])
  expect(read('core/app.js')).toContain(HEADER[0])
  expect(read('core/scratch-file.js')).toBe('local')
  expect(read('old/library.js')).toBe('old')
  expect(read('LICENSE')).toEqual(original)
})

it('requires manual review when license terms or the holder differ, and for unsafe or unknown targets', async () => {
  file('main.js', 'export {}')
  expect(planShield({ homes }).blockers.length).toBeGreaterThan(0)
  expect(() => planShield({ homes, scope: '../' })).toThrow()
  expect(() => planShield({ homes, scope: 'vendor' })).toThrow()
  for (const text of [original + '\nExtra rights reserved.', original.replace('Project Team', 'Original owner'),
    licenseText('Copyright (c) 2026 Different Holder')]) {
    file('LICENSE', text)
    const result = await shield({ homes, ...settings })
    expect(result.blockers.length).toBeGreaterThan(0)
    expect(read('LICENSE')).toBe(text)
    expect(read('main.js')).toBe('export {}')
  }
  file('LICENSE', original)
  const result = await shield({ homes, ...settings })
  expect(result.blockers).toEqual([])
  expect(verifyLicense(read('LICENSE'))).toBe(true)
  expect(existsSync(join(homes.project, 'robots.txt'))).toBe(false)
  await revert(homes, { id: result.id!, dryRun: false })
  expect(read('LICENSE')).toEqual(original)
})
