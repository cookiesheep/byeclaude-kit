import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

const manifests = ['package.json','apps/api/package.json','apps/observatory/package.json',
  'packages/bridge/package.json','packages/cli/package.json','packages/core/package.json','packages/shield/package.json']
const readmes = ['README.md','README.zh-CN.md']
const files = [...manifests,...readmes,'package-lock.json','packages/core/src/version.ts',
  'apps/observatory/src/evidence.ts','docs/migration.md','scripts/receipt-example.mjs']
let cwd: string
const read = (file: string) => readFileSync(join(cwd,file),'utf8')
const run = (...args: string[]) => spawnSync(process.execPath,[resolve('scripts/prepare-stable.mjs'),...args],
  { cwd, encoding:'utf8', windowsHide:true })

beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(),'bye-release-')))
  for (const file of files) {
    mkdirSync(dirname(join(cwd,file)),{recursive:true})
    copyFileSync(file,join(cwd,file))
  }
})
afterEach(() => rmSync(cwd,{recursive:true,force:true}))

it('previews without writing, updates the release files together and safely runs twice', () => {
  const input = JSON.parse(read('package-lock.json'))
  input.packages['node_modules/fixture'] = { version:'0.1.0-rc.2' }
  writeFileSync(join(cwd,'package-lock.json'),JSON.stringify(input,null,2) + '\n')
  const before = files.map(read)
  expect(run('--unknown').status).toBe(1)
  expect(run('--check').status).toBe(0)
  expect(files.map(read)).toEqual(before)
  const prepared = run()
  expect(prepared.stderr).toBe('')
  expect(prepared.status).toBe(0)
  const lock = JSON.parse(read('package-lock.json'))
  expect(lock.version).toBe('0.1.0')
  expect(lock.packages['node_modules/fixture']).toEqual(input.packages['node_modules/fixture'])
  for (const file of manifests) {
    const manifest = JSON.parse(read(file))
    expect(manifest.version).toBe('0.1.0')
    expect(lock.packages[file.replace(/\/?package\.json$/,'')].version).toBe(manifest.version)
  }
  expect(read('packages/core/src/version.ts')).toContain("VERSION = '0.1.0'")
  expect(read('apps/observatory/src/evidence.ts')).toContain("command = 'npx byeclaude-kit'")
  for (const file of readmes) {
    const doc = read(file)
    expect(doc.split('\n').slice(0,20)).toContain('npx byeclaude-kit')
    expect(doc).toContain('npm install -g byeclaude-kit\n')
    expect(doc).toContain('https://www.npmjs.com/package/byeclaude-kit')
    expect(doc).not.toMatch(/-rc\.2|codeload|候选版|\bRC\b|\/v0\.1\.0\//)
  }
  const stable = files.map(read)
  expect(run().status).toBe(0)
  expect(files.map(read)).toEqual(stable)
})

it.each(['package-lock.json','README.zh-CN.md'])('rejects drift in %s before changing any file', file => {
  const drift = file.endsWith('.json')
    ? read(file).replace(/"version": "[^"]+"/,'"version": "0.0.0"')
    : read(file).replace(/^npx .+$/m,'unknown installation command')
  writeFileSync(join(cwd,file),drift)
  const before = files.map(read)
  const rejected = run()
  expect(rejected.status).toBe(1)
  expect(rejected.stderr).toContain(file)
  expect(files.map(read)).toEqual(before)
})
