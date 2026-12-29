import { join, delimiter } from 'node:path'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { trustedGit } from '../packages/core/src/trusted-bin.js'
import { resolveCodexBinary } from '../packages/core/src/codex-client.js'

let home: string
let project: string
const program = (dir: string, bin: string) => join(dir, bin + (process.platform === 'win32' ? '.exe' : ''))
const make = (dir: string) => {
  mkdirSync(dir, { recursive: true })
  for (const name of ['git','codex']) writeFileSync(program(dir, name), 'inert fixture', { mode: 0o755 })
  return dir
}
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'bc-cli-path-')))
  project = join(home, 'repo', 'pkg')
  mkdirSync(project, { recursive: true })
  mkdirSync(join(home, 'repo', '.git'))
  vi.stubEnv('CODEX_BIN', undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { force:true, recursive:true, maxRetries:3 })
})
it('skips npm prepended bins and the whole audited worktree, even from a subpackage', () => {
  const installed = make(join(home, 'outside'))
  vi.stubEnv('PATH', [
    '.', make(join(home, 'node_modules/.bin')), make(join(home, 'repo', 'bin')), make(join(project,'bin')), installed,
  ].join(delimiter))
  expect(trustedGit(project)).toBe(program(installed,'git'))
  expect(resolveCodexBinary(undefined,project)).toBe(program(installed,'codex'))
})
it('does not follow PATH junctions into the checkout and honors an explicit Codex selection', () => {
  const bin = make(join(home, 'repo', 'tools'))
  const alias = join(home, 'linked')
  symlinkSync(bin, alias, process.platform === 'win32' ? 'junction' : 'dir')
  vi.stubEnv('PATH', alias)
  expect(() => trustedGit(project)).toThrow(/Git/)
  expect(() => resolveCodexBinary(undefined,project)).toThrow(/Install Codex/)
  expect(resolveCodexBinary(program(alias,'codex'), project)).toBe(program(bin,'codex'))
})
