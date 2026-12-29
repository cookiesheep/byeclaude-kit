import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { protectedName, unsafeContent } from './safety.mjs'

const entry = 'dist/cli/src/main.js'
export const aliases = ['byeclaude-kit','byeclaude']

// A glob alone would let stale builds and accidentally copied files leak into the release.
export function expectedPaths() {
  const tracked = execFileSync('git', ['ls-files','-z','--','packages'], { encoding: 'utf8', stdio: 'pipe' })
  const modules = tracked.split('\0').filter(file =>
    /^packages\/(?:cli|core|shield|bridge)\/src\/[\w/-]+\.ts$/.test(file))
    .map(file => file.replace(/^packages\//, 'dist/').replace(/\.ts$/, '.js'))
  if (!modules.includes(entry)) throw Error('Run the preflight from a checkout with all CLI sources tracked.')
  return ['LICENSE','README.md','package.json', ...modules].sort()
}

export function assertPaths(actual, expected) {
  const sorted = [...actual].sort()
  if (sorted.length !== expected.length || sorted.some((name,i) => name !== expected[i])) {
    throw Error('Unexpected or missing release file. Check tracked sources and rebuild in a clean checkout.')
  }
}

export function distPaths(dir, relative = 'dist') {
  const folder = join(dir, relative)
  const info = lstatSync(folder)
  if (info.isSymbolicLink() || !info.isDirectory()) throw Error('Invalid build directory')
  return readdirSync(folder, { withFileTypes: true }).flatMap(item => {
    const path = relative + '/' + item.name
    if (item.isDirectory()) return distPaths(dir, path)
    if (!item.isFile()) throw Error('Special build entry blocked')
    return [path]
  })
}

export function checkContent(path, data) {
  const name = path.replace(/^dist\//, '')
  if (protectedName(name) || unsafeContent(data) || /jsonl_bridge\.py|开发进度与自检账本/i.test(data.toString('utf8'))) {
    throw Error('Potential private content in release. Packaging blocked.')
  }
}

export function auditDirectory(cli) {
  const expected = expectedPaths()
  assertPaths(['LICENSE','README.md','package.json', ...distPaths(cli)], expected)
  for (const path of expected) {
    const file = join(cli, path)
    if (!lstatSync(file).isFile()) throw Error('Non-regular release file')
    const data = readFileSync(file)
    checkContent(path, data)
    if (path === 'LICENSE' || path === 'README.md') {
      if (!data.equals(readFileSync(path))) throw Error('Stale license or readme')
    }
  }
  const pkg = JSON.parse(readFileSync(join(cli,'package.json'), 'utf8'))
  if (pkg.name !== aliases[0] || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(pkg.version) ||
      pkg.private || pkg.publishConfig.access !== 'public' || pkg.type !== 'module' ||
      ['dependencies','optionalDependencies','bundledDependencies','bundleDependencies','peerDependencies','scripts']
        .some(key => Object.hasOwn(pkg,key))) throw Error('Unexpected package metadata')
  assertPaths(Object.keys(pkg.bin), [...aliases].sort())
  if (aliases.some(alias => pkg.bin[alias] !== entry) ||
      !readFileSync(join(cli,entry),'utf8').startsWith('#!/usr/bin/env node\n')) throw Error('Invalid CLI entry')
  return { expected, pkg }
}
