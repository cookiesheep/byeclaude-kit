import { it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkArtifact, checkPackageEntries, readTar } from '../packages/shield/src/artifact.js'
import { SPDX, TEMPLATE } from '../packages/shield/src/license.js'

it('does not accept misleading, misplaced or abbreviated license notices', () => {
  const pkg = new Map([
    ['package/package.json', Buffer.from('{"license":"SEE LICENSE IN LICENSE"}')],
    ['package/LICENSE', Buffer.from(TEMPLATE.slice(0, 200))],
    ['package/vendor/LICENSE', Buffer.from(TEMPLATE)],
  ])
  expect(checkPackageEntries(pkg).valid).toBe(false)
  pkg.set('package/LICENSE', Buffer.from(TEMPLATE))
  expect(checkPackageEntries(pkg).valid).toBe(true)
  pkg.set('package/entry.js', Buffer.from('export const x = true'))
  expect(checkPackageEntries(pkg, true).valid).toBe(false)
  expect(checkPackageEntries(new Map([
    ['sample/Cargo.toml', Buffer.from('[workspace]\nmembers = []\n')],
    ['sample/LICENSE', Buffer.from(TEMPLATE)],
  ])).valid).toBe(false)
  expect(() => readTar(Buffer.from('broken'))).toThrow()
  expect(() => readTar(Buffer.alloc(1024, 1))).toThrow()
})

it('verifies the effective OCI label in every Docker inspect JSON entry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oci-label-'))
  try {
    const file = join(dir, 'inspect.json')
    const entry = { Config: { Labels: { 'org.opencontainers.image.licenses': SPDX } } }
    writeFileSync(file, JSON.stringify([entry]))
    expect(checkArtifact(file).valid).toBe(true)
    writeFileSync(file, JSON.stringify([entry, { Config: { Labels: null } }]))
    expect(checkArtifact(file).valid).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
