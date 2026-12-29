import { expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { migrate, revert } from '../packages/core/src/migrate.js'
import { resolveHomes } from '../packages/core/src/paths.js'
import { branches, encode } from './protocol-samples.js'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'fixture-assets-'))
  const project = join(home, 'project')
  mkdirSync(project)
  const homes = resolveHomes({ home, project, env: {} })
  return { homes, cleanup: () => rmSync(home, { recursive: true, force: true, maxRetries: 3 }) }
}
it('combines all file-only targets and offline archives in one dry-run and reversible write', async () => {
  const { homes, cleanup } = fixture()
  try {
    const transcript = join(homes.home, 'sample.jsonl')
    const archive = join(homes.home, 'conversations.json')
    const output = join(homes.home, 'exports')
    writeFileSync(transcript, encode(branches))
    writeFileSync(archive, JSON.stringify([{ uuid: 'one', name: 'Fixture',
      chat_messages: [{ uuid: 'msg', sender: 'human', text: 'I prefer reviewer notes.' }] }]))
    writeFileSync(join(homes.project, 'CLAUDE.md'), 'Keep the formatting.\n')
    const opts = { homes, output, targets: ['gemini', 'cursor', 'opencode'] as const,
      sessions: [transcript, transcript], archives: [archive] }
    const preview = await migrate(opts)
    expect(preview.stats).toMatchObject({ duplicates: 1, openCodeExports: 1, archived: 1, capsules: 1 })
    expect(preview.id).toBeNull()
    expect(existsSync(output)).toBe(false)
    const result = await migrate({ ...opts, dryRun: false })
    expect(result.verifiedSessions).toEqual([])
    expect(readFileSync(join(output, 'index.html'), 'utf8')).toContain('ByeClaude')
    expect(readFileSync(join(homes.project, 'GEMINI.md'), 'utf8')).toContain('Keep the formatting.')
    const second = await migrate({ ...opts, dryRun: false })
    expect(second.changed).toBe(0)
    expect(second.stats).toMatchObject({ archived: 0, memoryChars: 0, capsules: 0 })
    await revert(homes, { id: result.id!, output, dryRun: false })
    expect(existsSync(output)).toBe(false)
    expect(existsSync(transcript)).toBe(true)
  } finally { cleanup() }
})
it('prevents implicit project relocation, accidental overwrite of an archive and missing reverse sources', async () => {
  const { homes, cleanup } = fixture()
  try {
    const path = join(homes.home, 'source.jsonl')
    writeFileSync(path, encode(branches.map(row => ({ ...row, cwd: join(homes.home, 'moved') }))))
    await expect(migrate({ homes, sessions: [path], targets: ['opencode'] })).rejects.toThrow(/relocate/)
    const relocated = await migrate({ homes, sessions: [path], targets: ['opencode'], relocate: true })
    expect(relocated.stats.openCodeExports).toBe(1)
    await expect(migrate({ homes, targets: ['claude'] })).rejects.toThrow(/source/)
    const archive = join(homes.home, 'conversations.json')
    writeFileSync(archive, JSON.stringify([{ uuid: 'sample', name: 'demo', chat_messages: [] }]))
    writeFileSync(join(homes.project, 'index.html'), 'untouched')
    await expect(migrate({ homes, targets: [], output: homes.project, archives: [archive], dryRun: false }))
      .rejects.toThrow(/Archive file/)
    expect(readFileSync(join(homes.project, 'index.html'), 'utf8')).toBe('untouched')
  } finally { cleanup() }
})

it('never attributes transcripts without a recorded directory from other projects to this workspace', async () => {
  const { homes, cleanup } = fixture()
  try {
    const folder = join(homes.claude, 'projects', 'unrelated')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'sample.jsonl'), encode(branches.map(r => ({ ...r, cwd: undefined }))))
    const result = await migrate({ homes, targets: ['opencode'], allProjects: true })
    expect(result.stats).toMatchObject({ skipped: 1, openCodeExports: 0 })
    expect(result.warnings.join(' ')).toContain('--relocate')
  } finally { cleanup() }
})
