import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { VERSION } from '../packages/core/src/version.js'

it('ships the same executable through both aliases without runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync('packages/cli/package.json', 'utf8'))
  expect(pkg.version).toBe(VERSION)
  expect(pkg.bin.byeclaude).toBe(pkg.bin['byeclaude-kit'])
  expect(pkg.dependencies ?? {}).toEqual({})
  expect(pkg.files).toEqual(['dist/**/*.js', 'LICENSE', 'README.md'])
})
