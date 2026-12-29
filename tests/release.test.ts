import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parseOptions, migration, protection, profile } from '../packages/cli/src/options.js'
import { receiptSvg } from '../packages/cli/src/receipt.js'
import { VERSION } from '../packages/core/src/version.js'

const files = ['README.md','README.zh-CN.md','docs/migration.md','docs/shield.md','docs/observatory.md']
const read = (path: string) => readFileSync(path,'utf8').replaceAll('\r\n','\n')
const scripts = JSON.parse(read('package.json')).scripts as Record<string,string>
const homes = profile({ home:resolve('synthetic-home'),project:resolve('synthetic-project') })
const candidate = VERSION.includes('-')
const ref = candidate ? 'v' + VERSION : 'main'

it.each(files)('validates local links and parses every CLI example in %s without invoking it', file => {
  const body = read(file)
  expect(body.match(/^```/gm)!.length % 2).toBe(0)
  for (const [,target,image] of body.matchAll(/\]\(([^)\s]+)\)|<img [^>]*?src="([^"]+)"/g)) {
    const link = target ?? image
    if (!link || link.startsWith('#')) continue
    const path = link.replace('https://github.com/cookiesheep/byeclaude-kit/blob/' + ref + '/','')
      .replace('https://raw.githubusercontent.com/cookiesheep/byeclaude-kit/' + ref + '/','')
    if (/^https:\/\//.test(path) || /^http:\/\/127\.0\.0\.1:43103(?:\/|$)/.test(path)) continue
    expect(existsSync(resolve(dirname(file),path.split('#')[0]!)),path).toBe(true)
  }
  for (const [,script] of body.matchAll(/^npm run ([\w:-]+)/gm)) expect(scripts[script!]).toBeTruthy()
  const commands = Array.from(body.matchAll(/^(?:npx )?byeclaude(?:-kit)? (.+)$/gm))
  expect(commands.length).toBeGreaterThan(0)
  for (const [,line] of commands) {
    const argv = line!.match(/"[^"]*"|\S+/g)!.map(token => token.replace(/^"|"$/g,''))
    const { command, v } = parseOptions(argv,false)
    if (command === 'migrate') migration(homes,v)
    if (command === 'shield') protection(homes,v)
  }
})

it('keeps both quickstarts consistent with the package, receipt renderer and distribution channel', () => {
  const guide = (file: string) => Array.from(read(file).matchAll(/```sh\n([\s\S]+?)```/g), m => m[1])
  expect(guide(files[0]!)).toEqual(guide(files[1]!))
  const svg = receiptSvg({ sessions:12, skills:4, mcp:2, memoryChars:18360, coveredLines:720 },'preview')
  expect(read('docs/receipt.svg').trim()).toBe(svg)
  const pkg = JSON.parse(read('packages/cli/package.json'))
  expect(pkg.version).toBe(VERSION)
  expect(new Set(Object.values(pkg.bin))).toEqual(new Set(['dist/cli/src/main.js']))
  expect(Object.keys(pkg.bin).sort()).toEqual(['byeclaude','byeclaude-kit'])
  const runner = candidate
    ? 'npx --yes --ignore-scripts https://codeload.github.com/cookiesheep/byeclaude-kit/tar.gz/v' + VERSION
    : 'npx byeclaude-kit'
  expect(read('apps/observatory/src/evidence.ts')).toContain(runner)
  for (const file of files.slice(0,2)) {
    const doc = read(file)
    expect(guide(file)[0]).toBe(runner + '\n')
    if (!candidate) {
      expect(guide(file)[1]).toBe('npx byeclaude-kit audit\n')
      expect(doc.split('\n').slice(0,30)).toContain('npx byeclaude-kit audit')
      expect(doc).toContain('npm install -g byeclaude-kit\n')
      expect(doc).toContain('https://www.npmjs.com/package/byeclaude-kit')
      expect(doc).not.toMatch(/codeload\.github|候选版|\bRC\b|\/v\d+\.\d+\.\d+\//)
    }
    expect(doc).toContain('npx byeclaude-kit')
    expect(doc).toContain('byeclaude migrate --dry-run\nbyeclaude migrate --apply\ncodex resume')
    expect(doc).not.toMatch(/xiaohongshu|小红书/i)
    expect(doc).toMatch(/--copy x\n.*--copy hn\n.*--copy v2ex/)
    const first = doc.split('\n').slice(0,30).join('\n')
    expect(first).toContain(runner)
    expect(first).toContain('docs/hero.svg')
    expect(first).toContain('docs/receipt.svg')
    expect(doc).toContain('docs/observatory-card.svg')
    expect(doc).toContain('docs/observatory-sample.json')
  }
})

it('runs the source launcher with the same version as the published executable', () => {
  const version = execFileSync(process.execPath,['scripts/try.mjs','--version'],{encoding:'utf8',stdio:'pipe'})
  expect(version.trim()).toBe(VERSION)
})

it('keeps the lowest tested Node release in the workspace, package and operating system matrix', () => {
  const root = JSON.parse(read('package.json'))
  expect(root.version).toBe(VERSION)
  expect(root.engines.node).toBe('^22.13.0 || >=24.0.0')
  expect(JSON.parse(read('packages/cli/package.json')).engines.node).toBe(root.engines.node)
  const workflow = read('.github/workflows/ci.yml')
  expect(workflow).toContain("node: ['22.13.0', '24.19.0']")
  expect(workflow).toContain('os: [ubuntu-latest, windows-latest, macos-latest]')
})

it('rejects stale pack files, protected names, opaque bytes and embedded credentials', () => {
  const program = [
    "import assert from 'node:assert/strict'",
    "import { assertPaths, checkContent } from './scripts/package-contents.mjs'",
    "assert.throws(() => assertPaths(['entry.js','leftover.js'],['entry.js']))",
    "assert.throws(() => assertPaths([],['entry.js']))",
    "assert.throws(() => checkContent('dist/.env.backup',Buffer.from('fixture')))",
    "assert.throws(() => checkContent('dist/a.js',Buffer.from([0,1,2])))",
    "assert.throws(() => checkContent('dist/a.js',Buffer.from('ghp' + '_' + 'X'.repeat(36))))",
    "checkContent('dist/a.js',Buffer.from('export const value = 1'))",
  ]
  execFileSync(process.execPath,['--input-type=module','-'],{input:program.join('\n'),stdio:'pipe',windowsHide:true})
})
