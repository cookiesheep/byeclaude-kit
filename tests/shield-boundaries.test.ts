import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { revert } from '../packages/core/src/migrate.js'
import { resolveHomes, type Homes } from '../packages/core/src/paths.js'
import { licenseText, planShield, shield, verifyLicense } from '../packages/shield/src/index.js'

let homes: Homes
const owner = 'Fixture Team'
const opts = { holder: owner, confirmRights: true, dryRun: false }
const mit = readFileSync('LICENSE', 'utf8')
const read = (name: string) => readFileSync(join(homes.project, name), 'utf8')
function write(name: string, text: string) {
  const file = join(homes.project, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'license-boundaries-'))
  homes = resolveHomes({ env: {}, home, project: join(home, 'project') })
  write('entry.ts', 'export const owned = true\n')
})
afterEach(() => rmSync(homes.home, { recursive: true, force: true, maxRetries: 5 }))

it.each(['Copyright (c) 2005', 'Copyright © 1997–2019', 'Copyright (c) 2010-2022'])(
  'retains the original single notice %s across packages and restores every byte', async prefix => {
    const line = prefix + ' ' + owner
    const source = mit.replace(/^Copyright .+$/m, line).replace(/\r?\n/g, '\r\n')
    write('LICENSE', source)
    write('lib/package.json', '{"name":"lib","license":"MIT"}')
    const result = await shield({ homes, ...opts })
    expect(result.blockers).toEqual([])
    for (const name of ['LICENSE', 'lib/LICENSE']) {
      expect(verifyLicense(read(name))).toBe(true)
      expect(read(name).split(/\r?\n/)[4]).toBe(line)
    }
    expect((await shield({ homes, ...opts })).changed).toBe(0)
    await revert(homes, { id: result.id!, dryRun: false })
    expect(read('LICENSE')).toBe(source)
    expect(existsSync(join(homes.project, 'lib/LICENSE'))).toBe(false)
  })

const declarations = [
  ['package.json', '{"name":"library","license":"Apache-2.0"}'],
  ['package.json', '{"private":true,"license":"UNLICENSED"}'],
  ['package.json', '{"license":"SEE LICENSE IN docs/CUSTOM.md"}'],
  ['Cargo.toml', '[package]\nlicense = "MIT OR GPL-3.0-only"\n'],
  ['Cargo.toml', '[package]\nlicense-file = "custom-notice"\n'],
  ['pyproject.toml', '[project]\nlicense = "BSD-2-Clause"\n'],
  ['pyproject.toml', '[project]\nlicense = { text = "Apache-2.0" }\n'],
  ['pyproject.toml', '[project]\nlicense.file = "docs/terms"\n'],
  ['Dockerfile', 'FROM scratch\nLABEL org.opencontainers.image.licenses="Apache-2.0"\n'],
  ['Dockerfile', 'FROM scratch\nLABEL org.opencontainers.image.licenses GPL-3.0-only\n'],
] as const

it.each(declarations)('preserves a separately licensed subtree at %s · %s', async (name, source) => {
  write('nested/' + name, source)
  write('nested/00-before.ts', 'export const upstream = true')
  write('nested/sub/module.ts', 'upstream')
  write('nested/sub/package.json', '{"license":"MIT"}')
  const result = await shield({ homes, ...opts })
  expect(result.blockers).toEqual([])
  expect(result.warnings.join(' ')).toContain('nested')
  expect(result.stats.added).toBe(1)
  expect(read('entry.ts')).toContain('LicenseRef-MITNC-1.1')
  expect(read('nested/' + name)).toBe(source)
  expect(read('nested/00-before.ts')).toBe('export const upstream = true')
  expect(read('nested/sub/module.ts')).toBe('upstream')
  expect(read('nested/sub/package.json')).toBe('{"license":"MIT"}')
  expect(existsSync(join(homes.project, 'nested/LICENSE'))).toBe(false)
  expect(existsSync(join(homes.project, 'nested/sub/LICENSE'))).toBe(false)
})

it.each(declarations)('blocks a conflicting license at the selected root · %s · %s', async (name, source) => {
  write(name, source)
  const result = await shield({ homes, ...opts })
  expect(result.blockers.join(' ')).toContain(name)
  expect(result.id).toBeNull()
  expect(result.compliant).toBe(false)
  expect(read('entry.ts')).not.toContain('LicenseRef')
  expect(read(name)).toBe(source)
  expect(existsSync(join(homes.project, 'LICENSE'))).toBe(false)
})

it.each(['MIT', 'Apache-2.0'])('resolves inherited Cargo terms before editing a member · %s', async license => {
  write('Cargo.toml', '[workspace]\nmembers=["member"]\n[workspace.package]\nlicense="' + license + '"\n')
  write('member/Cargo.toml', '[package]\nlicense.workspace=true\n')
  write('member/src/lib.rs', 'pub fn f() {}')
  const result = await shield({ homes, ...opts })
  expect(result.blockers).toEqual([])
  expect(read('Cargo.toml')).toContain('license="' + license + '"')
  if (license === 'MIT') {
    expect(read('member/Cargo.toml')).toContain('license-file="LICENSE"')
    expect(read('member/src/lib.rs')).toContain('LicenseRef')
  } else {
    expect(read('member/Cargo.toml')).toContain('license.workspace=true')
    expect(read('member/src/lib.rs')).not.toContain('LicenseRef')
    expect(existsSync(join(homes.project, 'member/LICENSE'))).toBe(false)
  }
})

it('guards the exact preview against edits and does not expand it to new files', async () => {
  const plan = planShield({ homes, ...opts })
  write('entry.ts', 'edited after preview')
  await expect(shield({ homes, ...opts }, plan)).rejects.toThrow(/stale/i)
  expect(read('entry.ts')).toBe('edited after preview')
  expect(existsSync(join(homes.project, 'LICENSE'))).toBe(false)
  const next = planShield({ homes, ...opts })
  write('later.ts', 'unreviewed')
  await shield({ homes, ...opts }, next)
  expect(read('later.ts')).toBe('unreviewed')
})

it('requires the same ownership decision and project when applying an approved preview', async () => {
  const check = planShield({ homes, check: true })
  await expect(shield({ homes, ...opts }, check)).rejects.toThrow(/preview/i)
  const plan = planShield({ homes, ...opts, dryRun: true })
  await expect(shield({ homes, ...opts, confirmRights: false }, plan)).rejects.toThrow(/preview/i)
  await expect(shield({ homes, ...opts, scope: 'other' }, plan)).rejects.toThrow(/preview/i)
  expect(existsSync(join(homes.project, 'LICENSE'))).toBe(false)
  expect((await shield({ homes, ...opts }, plan)).dryRun).toBe(false)
})

it('rechecks unchanged license evidence before adding headers from an approved preview', async () => {
  write('LICENSE', licenseText('Copyright (c) 2021 ' + owner))
  write('package.json', '{"license":"SEE LICENSE IN LICENSE"}')
  const plan = planShield({ homes, ...opts })
  write('package.json', '{"license":"Apache-2.0"}')
  await expect(shield({ homes, ...opts }, plan)).rejects.toThrow(/changed|stale/i)
  expect(read('entry.ts')).not.toContain('LicenseRef')
})
