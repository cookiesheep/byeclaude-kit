import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

const scanner = resolve('scripts/scan-staged.mjs')
const env = { ...process.env }
for (const name of Object.keys(env)) {
  if (/^GIT_(DIR|INDEX_FILE|WORK_TREE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(name)) delete env[name]
}
let cwd: string
function git(...args: string[]) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
}
function stage(name: string, content: string | Buffer) {
  const file = join(cwd, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  git('add', '-f', '--', name)
}
function scan(...args: string[]) {
  return spawnSync(process.execPath, [scanner, ...args], { cwd, env, encoding: 'utf8' })
}
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'bye-guard-'))
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
})
afterEach(() => rmSync(cwd, { recursive: true, force: true }))

it('checks the staged blob when the working copy has been replaced', () => {
  const fake = ['ghp', 'A'.repeat(36)].join('_')
  stage('demo.txt', fake)
  writeFileSync(join(cwd, 'demo.txt'), 'safe')
  const result = scan()
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('possible credential')
  expect(result.stdout + result.stderr).not.toContain(fake)
})

it('accepts tracked UTF-8, empty files and environment references without scanning unstaged content', () => {
  stage('图 示/ok.md', '允许\n')
  stage('empty', '')
  stage('example.ts', 'const token = process.env.GITHUB_TOKEN')
  writeFileSync(join(cwd, 'example.ts'), 'sk-' + 'x'.repeat(40))
  expect(scan().status).toBe(0)
  expect(scan('--all').status).toBe(0)
})

it.each(['docs/jsonl_bridge.py', 'nested/JSONL_BRIDGE.PY', 'docs/开发进度与自检账本.md',
  'demo/.env.production', 'tmp/nested.txt', 'test/private.key', 'keys/credentials.json', 'local/session.jsonl'])(
  'refuses forced inclusion of %s', name => {
    stage(name, 'ignored')
    expect(scan().stderr).toContain('protected filename')
  })

it.each(['RATE_SECRET','BYECLAUDE_SITE_SECRET','SITE_KEYS'])('protects static %s assignments but accepts runtime references', key => {
  const marker = 'not-for-publication-'.repeat(2)
  stage('worker.ts', key + ': process.env.' + key)
  expect(scan().status).toBe(0)
  for (const value of [marker, JSON.stringify(marker), ...(key === 'SITE_KEYS'
    ? [JSON.stringify({ sample_site: marker }), JSON.stringify(JSON.stringify({ sample_site: marker }))] : [])]) {
    stage('worker.ts', key + ' = ' + value)
    const result = scan()
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).not.toContain(marker)
  }
})

it('finds a protected filename even after a later commit removes it', () => {
  // Isolated synthetic Git objects. No secrets, transcripts, hooks or network.
  stage('output/transient.txt', 'synthetic')
  git('config', 'user.name', 'Synthetic')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.hooksPath', 'empty-hooks')
  git('commit', '-qm', 'test: transient fixture')
  git('rm', '-q', '--cached', 'output/transient.txt')
  stage('okay.md', 'public')
  git('commit', '-qm', 'test: sanitized fixture')
  expect(scan('--all').status).toBe(0)
  const history = scan('--history')
  expect(history.status).toBe(1)
  expect(history.stderr).toContain('protected filename')
  expect(history.stderr).not.toContain('transient')
})

it('rejects a staged symlink without following the target', () => {
  stage('base', 'ordinary text')
  const hash = git('rev-parse', ':base')
  git('update-index', '--add', '--cacheinfo', '120000,' + hash + ',link')
  expect(scan().stderr).toContain('non-regular')
})

it.each([Buffer.from([0, 1]), Buffer.from([255, 254]), ['C:', 'Users', 'privateFixture', 'notes'].join('\\'),
  ['', 'home', 'privateFixture', 'notes'].join('/'), 'api_key=' + 'a'.repeat(24)])(
  'rejects opaque or sensitive content %#', value => {
    stage('plain.txt', value)
    expect(scan().status).toBe(1)
  })
