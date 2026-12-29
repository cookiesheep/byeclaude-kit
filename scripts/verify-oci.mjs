import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Only the generated fixture is sent to the local engine. Never execute a project Dockerfile.
const build = process.argv.includes('--build')
if (build && process.platform !== 'linux') throw Error('Use a local Linux Docker engine for --build')
const executable = fileURLToPath(new URL('../packages/cli/dist/cli/src/main.js', import.meta.url))
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bye-oci-')))
const project = join(root, 'project')
const home = join(root, 'home')
const artifact = join(root, 'inspect.json')
const file = join(project, 'Dockerfile')
const key = 'org.opencontainers.image.licenses'
const spdx = 'LicenseRef-MITNC-1.1'
const original = 'FROM scratch\nCOPY LICENSE /LICENSE\nLABEL org.example.keep="fixture" ' + key + '="MIT"\n'

function cli(args, expected = 0) {
  const result = spawnSync(process.execPath, [executable, ...args, '--home', home, '--project', project, '--json'],
    { cwd: root, encoding: 'utf8', timeout: 30000, windowsHide: true })
  assert.equal(result.status, expected, result.stderr || result.stdout)
  return JSON.parse(result.stdout)
}

function inspect() {
  if (!build) return [{ Config: { Labels: { 'org.example.keep': 'fixture', [key]: spdx } } }]
  const tag = 'bye-fixture-' + randomUUID()
  const docker = (...args) => execFileSync('docker', ['--host=unix:///var/run/docker.sock', ...args],
    { cwd: project, timeout: 90000, encoding: 'utf8', stdio: 'pipe' })
  docker('build', '--network=none', '--pull=false', '--tag', tag, '.')
  try { return JSON.parse(docker('image', 'inspect', tag)) }
  finally { docker('image', 'rm', tag) }
}

try {
  mkdirSync(home)
  mkdirSync(project)
  writeFileSync(file, original)
  const apply = ['shield', '--holder', 'Synthetic Fixture', '--confirm-rights', '--apply']
  const first = cli(apply)
  assert.equal(first.changed, 2)
  assert.ok(first.id)
  assert.equal(cli(apply).changed, 0)
  assert.deepEqual(readdirSync(project).sort(), ['Dockerfile', 'LICENSE'])
  assert.equal(readFileSync(file, 'utf8'), original.replace('"MIT"', '"' + spdx + '"'))
  const images = inspect()
  assert.equal(images.length, 1)
  const labels = images[0].Config.Labels
  assert.equal(labels['org.example.keep'], 'fixture')
  assert.equal(labels[key], spdx)
  writeFileSync(artifact, JSON.stringify(images))
  const verify = ['shield', '--artifact', artifact]
  assert.equal(cli(verify).valid, true)
  labels[key] = 'MIT'
  writeFileSync(artifact, JSON.stringify(images))
  assert.equal(cli(verify, 1).valid, false)
  cli(['revert', '--id', first.id, '--apply'])
  assert.deepEqual(readdirSync(project), ['Dockerfile'])
  assert.equal(readFileSync(file, 'utf8'), original)
  console.log('PASS ' + (build ? 'Docker scratch image' : 'Synthetic OCI metadata') +
    ' · preserved sibling label · verified ' + spdx + ' · rejected drift · idempotent apply and exact revert')
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
