import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { headerLines } from '../packages/shield/src/headers.js'
import { incrementalCheck } from '../packages/shield/src/incremental.js'

const sandbox = mkdtempSync(join(tmpdir(), 'bye-shield-ci-'))
const root = join(sandbox, 'target')
const zero = '0'.repeat(40)
let original: string, upstream: string, unknown: string, risks: string, broken: string, boundary: string, proposed: string

function git(...args: string[]) {
  return execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', encoding: 'utf8' }).trim()
}

function save(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

function commit() {
  git('add', '--', '.')
  execFileSync(process.execPath, [resolve('scripts/scan-staged.mjs')], { cwd: root, stdio: 'pipe' })
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'test(fixture): exercise a committed license transition')
  return git('rev-parse', 'HEAD')
}

function metadata(stage: 'start' | 'unknown' | 'risks') {
  const dependencies = stage === 'start' ? { utility: '1.0.0' } : { utility: '1.0.0', opaque: '2.0.0' }
  const devDependencies = stage === 'risks' ? { devtool: '3.0.0' } : {}
  save('package.json', JSON.stringify({ dependencies, devDependencies, scripts: { prepare: 'node canary.txt' } }))
  save('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
    '': { dependencies, devDependencies },
    'node_modules/utility': stage === 'risks'
      ? { version: '1.0.0', license: 'GPL-3.0-only', dependencies: { indirect: '4.0.0' } }
      : { version: '1.0.0', license: 'MIT' },
    ...(stage === 'risks' ? {
      'node_modules/indirect': { version: '4.0.0', license: 'AGPL-3.0-or-later' },
      'node_modules/devtool': { version: '3.0.0', license: 'GPL-2.0-only', dev: true },
    } : {}),
  } }))
}

beforeAll(() => {
  mkdirSync(root)
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
  save('canary.txt', 'require("node:fs").writeFileSync("executed", "unexpected")')
  save('.gitattributes', '*.ts diff=canary\n')
  git('config', 'diff.canary.textconv', 'node canary.txt')
  save('src/legacy.ts', 'old\n')
  save('src/moving.ts', 'original\n')
  save('src/old/LICENSE', 'Independent upstream grant\n')
  save('src/existing/package.json', '{"name":"base","license":"Apache-2.0"}\n')
  save('src/python/pyproject.toml', '[project]\nname="demo"\nlicense="BSD-3-Clause"\n')
  save('Cargo.toml', '[workspace]\n[workspace.package]\nlicense="Apache-2.0"\n')
  save('src/crate/Cargo.toml', '[package]\nname="base"\nlicense.workspace=true\n')
  save('src/ours/package.json', '{"name":"new","license":"MIT"}\n')
  save('src/we-own/Cargo.toml', '[workspace]\n[workspace.package]\nlicense="MIT"\n')
  save('src/we-own/member/Cargo.toml', '[package]\nname="owned"\nlicense.workspace=true\n')
  metadata('start')
  original = commit()
  save('src/shared.ts', headerLines('shared.ts').join('\n') + '\n')
  upstream = commit()
  metadata('unknown')
  unknown = commit()
  metadata('risks')
  risks = commit()
  save('package-lock.json', '{')
  broken = commit()
  save('src/ours/package.json', '{"name":"new","license":"Apache-2.0"}\n')
  save('src/ours/app.ts', 'changed boundary\n')
  save('src/another/LICENSE', 'New independent license\n')
  save('src/another/hidden.py', 'added boundary\n')
  save('src/we-own/member/src/main.rs', 'fn main(){}\n')
  boundary = commit()

  git('checkout', '-q', '--detach', original)
  save('src/legacy.ts', 'updated legacy file\n')
  save('src/moved.ts', readFileSync(join(root, 'src/moving.ts'), 'utf8'))
  unlinkSync(join(root, 'src/moving.ts'))
  save('src/shared.ts', 'PRIVATE_SOURCE_SENTINEL\n')
  save('src/with,prop%0A#file.ts', '::error::untrusted source\n')
  save('src/partial.rs', headerLines('partial.rs')[0]! + '\n')
  save('src/run.py', '#!/usr/bin/python3\n# coding: utf-8\n' + headerLines('run.py').join('\n') + '\n')
  save('src/old/external.ts', 'separate\n')
  save('src/existing/entry.ts', 'separate package\n')
  save('src/python/main.py', 'separate package\n')
  save('src/crate/lib.rs', 'inherited separate grant\n')
  save('src/vendor/library.c', 'vendored\n')
  save('src/third-party/external.py', 'vendored\n')
  save('src/upstream.ts', '// Copyright (c) 2020 Another team\n')
  save('src/auto.ts', '// Code generated. Do not edit.\n')
  save('src/library.ts', '// SPDX-License-Identifier: Apache-2.0\n')
  save('src/ignored.md', 'plain docs\n')
  save('outside.ts', 'unrelated\n')
  proposed = commit()
  expect(git('diff', '--find-renames', '--name-status', original, proposed)).toContain('R100\tsrc/moving.ts\tsrc/moved.ts')
  // None of these changes should affect raw Git snapshot comparisons.
  save('src/shared.ts', headerLines('shared.ts').join('\n') + '\n')
  save('src/untracked.ts', 'untracked\n')
  save('package.json', '{')
})

afterAll(() => rmSync(sandbox, { recursive: true, force: true, maxRetries: 5 }))

function action(event: string, payload: unknown, inputs: Record<string, string> = {}) {
  const path = join(sandbox, 'event.json')
  const outputs = join(sandbox, 'outputs.txt')
  const summary = join(sandbox, 'summary.md')
  writeFileSync(path, JSON.stringify(payload))
  writeFileSync(outputs, '')
  writeFileSync(summary, '')
  const proc = spawnSync(process.execPath, [resolve('action.mjs')], {
    cwd: root, encoding: 'utf8', timeout: 25000, windowsHide: true,
    env: {
      ...process.env, INPUT_SCOPE: 'src', INPUT_STRICT: 'false', INPUT_BASE: '', INPUT_HEAD: '',
      GITHUB_WORKSPACE: root, GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: path,
      GITHUB_OUTPUT: outputs, GITHUB_STEP_SUMMARY: summary, GIT_DIR: join(sandbox, 'missing-git-dir'), ...inputs,
    },
  })
  expect(proc.error).toBeUndefined()
  // Only Node's documented loader notice is allowed. Unexpected diagnostics still fail.
  const diagnostics = proc.stderr.replace(
    /^\(node:\d+\) ExperimentalWarning: stripTypeScriptTypes is an experimental feature and might change at any time\r?\n(?:\(Use .+? --trace-warnings \.\.\..+? where the warning was created\)\r?\n)?/, '')
  expect(diagnostics).toBe('')
  expect(existsSync(join(root, 'executed'))).toBe(false)
  return { code: proc.status, log: proc.stdout, summary: readFileSync(summary, 'utf8'),
    values: Object.fromEntries(readFileSync(outputs, 'utf8').trim().split('\n').map(row => row.split('='))) }
}

it('loads the committed Action entry on a PR and checks additions against the common ancestor', () => {
  const result = action('pull_request', { pull_request: { base: { sha: upstream }, head: { sha: proposed } } },
    { GITHUB_SHA: broken })
  expect(result.code).toBe(1)
  expect(result.values).toMatchObject({
    status: 'failed', passed: 'false', 'checked-files': '5', 'missing-headers': '4', 'dependency-risks': '0',
  })
  expect(result.log).toContain('file=src/shared.ts::')
  expect(result.log).toContain('file=src/moved.ts::')
  expect(result.log).toContain('file=src/partial.rs::')
  expect(result.log).toContain('file=src/with%2Cprop%250A%23file.ts::')
  expect(result.log).not.toMatch(/PRIVATE_SOURCE|untrusted source|outside\.ts|legacy\.ts|untracked\.ts/)
  expect(result.summary).toContain('| missing-headers | 4 |')
  expect(result.summary).not.toContain('src/')
})

it('uses explicit revisions literally and keeps scope, generated, upstream and nested-license exemptions', () => {
  const result = action('pull_request', {}, { INPUT_BASE: upstream, INPUT_HEAD: proposed, INPUT_SCOPE: './src/' })
  expect(result.values['missing-headers']).toBe('3')
  expect(result.log).not.toContain('shared.ts')
  const report = incrementalCheck({ root, base: original })
  expect(report.findings.map(x => x.path).sort()).toEqual([
    'outside.ts', 'src/moved.ts', 'src/partial.rs', 'src/shared.ts', 'src/with,prop%0A#file.ts',
  ])
})

it('requires review for new license boundaries and resolves the closest Cargo workspace from committed files', () => {
  const report = incrementalCheck({ root, base: broken, head: boundary, scope: 'src' })
  expect(report.passed).toBe(false)
  expect(report.findings.filter(f => f.kind === 'coverage' && f.severity === 'error').map(f => f.path).sort())
    .toEqual(['src/another/LICENSE', 'src/ours/package.json'])
  expect(report.findings.filter(f => f.kind === 'header').map(f => f.path)).toEqual(['src/we-own/member/src/main.rs'])
})

it('uses the full initial tree on a first push and skips branch deletion explicitly', () => {
  const added = action('push', { before: zero, after: original })
  expect(added.code).toBe(1)
  expect(added.values).toMatchObject({ 'checked-files': '2', 'missing-headers': '2', 'dependency-changes': '1' })
  const deleted = action('push', { before: original, after: zero, deleted: true })
  expect(deleted.code).toBe(0)
  expect(deleted.values).toMatchObject({ status: 'skipped', passed: 'true' })
})

it('warns about unknown dependency evidence and enforces strict mode on the real Action entry', () => {
  const event = { before: upstream, after: unknown }
  const regular = action('push', event)
  expect(regular.code).toBe(0)
  expect(regular.values).toMatchObject({ status: 'passed', warnings: '1', 'dependency-risks': '1' })
  expect(regular.log).toContain('opaque (unknown')
  const strict = action('push', event, { INPUT_STRICT: 'true' })
  expect(strict.code).toBe(1)
  expect(strict.values.passed).toBe('false')
})

it('fails on GPL license drift and transitive AGPL, flags dev usage, and leaves unchanged risks out', () => {
  const result = action('push', { before: unknown, after: risks })
  expect(result.code).toBe(1)
  expect(result.values).toMatchObject({ errors: '2', warnings: '1', 'dependency-changes': '3', 'dependency-risks': '3' })
  expect(result.log).toContain('utility (high, runtime). GPL.')
  expect(result.log).toContain('indirect (high, runtime). AGPL.')
  expect(result.log).toContain('devtool (review, development)')
  expect(result.log).not.toContain('opaque')
  expect(incrementalCheck({ root, base: risks, head: risks, strict: true })).toMatchObject({ passed: true, findings: [] })
})

it('reports missing history and malformed manifests instead of claiming complete coverage', () => {
  const missing = action('push', { before: 'f'.repeat(40), after: original })
  expect(missing.code).toBe(1)
  expect(missing.log).toContain('fetch-depth: 0')
  expect(missing.values.status).toBe('error')
  const report = incrementalCheck({ root, base: risks, head: broken })
  expect(report.passed).toBe(false)
  expect(report.findings).toContainEqual(expect.objectContaining({
    kind: 'coverage', severity: 'error', path: 'package-lock.json', message: expect.stringContaining('Invalid JSON'),
  }))
})

it('rejects unsafe revisions, path traversal and accidental empty scope without logging input', () => {
  const invalid = action('push', {}, { INPUT_BASE: '--help\n::error::INJECTION', INPUT_HEAD: proposed })
  expect(invalid.code).toBe(1)
  expect(invalid.log).not.toContain('INJECTION')
  for (const scope of ['../outside', '/root', '..\\foo', 'D:\\tmp', 'vendor', 'src//more', 'no-match']) {
    expect(() => incrementalCheck({ root, base: original, scope })).toThrow(/scope/i)
  }
})
