import { expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverSessions, mapPath, projectSlug, resolveHomes, sameDirectory } from '../packages/core/src/paths.js'

it('resolves isolated Windows paths, drive maps, UNC roots, spaces and overrides', () => {
  const h = resolveHomes({ env: { USERPROFILE: 'F:\\Profile', HOME: '/wrong', CODEX_SQLITE_HOME: 'S:\\db',
    CLAUDE_CONFIG_DIR: 'D:\\private', CODEX_HOME: 'D:\\codex' }, platform: 'win32', project: 'D:\\code\\中文 slug' })
  expect(h).toMatchObject({ claudeJson: 'F:\\Profile\\.claude.json', codex: 'D:\\codex',
    claude: 'D:\\private', sqlite: 'S:\\db', projectSlug: 'D--code----slug' })
  expect(sameDirectory('F:\\Alpha', 'f:\\alpha\\', 'win32')).toBe(true)
  expect(mapPath('/mnt/f/test project', 'win32')).toBe('F:\\test project')
  expect(mapPath('F:\\a\\data', 'linux', true)).toBe('/mnt/f/a/data')
  expect(resolveHomes({ home: '\\\\server\\share', platform: 'win32', env: {} }).agents).toBe('\\\\server\\share\\.agents')
  expect(() => projectSlug('directory', '..')).toThrow()
})

it.each(['darwin', 'linux'] as const)('honors home, explicit client paths and project-name override on %s', platform => {
  const home = '/sample/profile'
  const h = resolveHomes({ platform, env: { HOME: home, USERPROFILE: 'x', CODEX_HOME: '/other',
    CLAUDE_CODE_PROJECT_DIR_NAME: 'alpha' }, project: '/work/alpha', codex: '~/portable' })
  expect(h).toMatchObject({ home, claude: home + '/.claude', codex: home + '/portable', sqlite: home + '/portable',
    agents: home + '/.agents', projectSlug: 'alpha' })
})
it('isolates projects with colliding slugs and excludes agent logs', () => {
  const home = mkdtempSync(join(tmpdir(), 'discover-'))
  try {
    const h = resolveHomes({ env: {}, home, project: join(home, 'a b') })
    const root = join(h.claude, 'projects', h.projectSlug)
    mkdirSync(root, { recursive: true })
    const own = join(root, 'one.jsonl')
    writeFileSync(own, JSON.stringify({ cwd: h.project }))
    writeFileSync(join(root, 'two.jsonl'), JSON.stringify({ cwd: join(home, 'a-b') }))
    writeFileSync(join(root, 'agent-one.jsonl'), JSON.stringify({ cwd: h.project }))
    expect(discoverSessions(h)).toEqual([own])
    expect(discoverSessions(h, true).length).toBe(2)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
