import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { planAssets, type AssetPlan } from '../packages/core/src/assets.js'
import { resolveHomes, type Homes, type Target } from '../packages/core/src/paths.js'
import { applyChanges, revertSnapshot } from '../packages/core/src/snapshot.js'

// Restricted Windows tokens can forbid creating hard links even in disposable directories.
// Preserve coverage of the nlink check with a virtual stat only on those filesystems.
const deniedLinks = vi.hoisted(() => new Set<string>())
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, lstatSync(path: string, options?: { throwIfNoEntry?: boolean }) {
    const stat = fs.lstatSync(path, options)
    if (stat && deniedLinks.has(path)) stat.nlink = 2
    return stat
  } }
})

let root: string
let h: Homes
let p: string
const all: Target[] = ['codex', 'gemini', 'cursor']
const plan = (targets = all) => planAssets(h, targets)
const save = (path: string, content: string | Uint8Array) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}
const read = (file: string) => readFileSync(file, 'utf8')
const body = (a: AssetPlan, path: string) => {
  const out = a.changes.find(c => c.path === path)
  return out ? Buffer.from(out.data).toString() : undefined
}
const allText = (a: AssetPlan) => a.changes.map(c => Buffer.from(c.data).toString()).join('\n')
const snapshot = () => ({ roots: [root], stateDir: h.state })
const apply = (a: AssetPlan) => applyChanges(a.changes, snapshot())
const skill = (name: string) => '---\nname: ' + name + '\ndescription: A portable task\n---\nFollow the helper.\n'

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'bye-mapping-')))
  p = join(root, 'work 项目')
  h = resolveHomes({ home: join(root, 'account'), project: p, env: {} })
  mkdirSync(p)
})
afterEach(() => {
  deniedLinks.clear()
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
})

it('does not synthesize files when no assets or no targets exist', () => {
  expect(plan().changes).toHaveLength(0)
  save(join(p, 'CLAUDE.md'), 'Source')
  expect(plan([]).changes).toHaveLength(0)
  expect(existsSync(h.state)).toBe(false)
})

it('merges global and nested guidance, preserves custom CRLF content and restores exact bytes', async () => {
  const original = '\uFEFF# 手工规则  \r\nLine two  '
  const target = join(p, 'AGENTS.md')
  save(target, original)
  save(join(h.claude, 'CLAUDE.md'), 'Personal language')
  save(join(p, 'CLAUDE.md'), 'Project guidance')
  save(join(p, '.claude', 'CLAUDE.md'), 'Additional rules')
  save(join(p, 'nested', 'CLAUDE.md'), 'Service guidance')
  save(join(p, 'vendor', 'CLAUDE.md'), 'Skip library')
  save(join(p, 'node_modules', 'dependency', 'CLAUDE.md'), 'Skip dependency')
  const a = plan()
  expect(body(a, target)?.startsWith(original + '\r\n\r\n')).toBe(true)
  expect(body(a, target)).not.toMatch(/(?<!\r)\n/)
  expect(body(a, target)).toContain('Project guidance')
  expect(body(a, target)).toContain('Additional rules')
  expect(body(a, target)).not.toContain('Personal language')
  expect(body(a, join(h.codex, 'AGENTS.md'))).toContain('Personal language')
  expect(body(a, join(h.gemini, 'GEMINI.md'))).toContain('Personal language')
  expect(body(a, join(p, 'nested', 'GEMINI.md'))).toContain('Service guidance')
  expect(allText(a)).not.toContain('Skip ')
  expect(a.stats.rules).toBe(4)
  expect(read(target)).toBe(original)
  const result = await apply(a)
  const next = plan()
  expect(next.changes).toEqual([])
  expect(next.stats.rules).toBe(0)
  await revertSnapshot(result.id!, snapshot())
  expect(readFileSync(target)).toEqual(Buffer.from(original))
  expect(existsSync(join(h.gemini, 'GEMINI.md'))).toBe(false)
})

it('replaces only intact managed blocks and protects hand edits between migrations', async () => {
  const source = join(p, 'CLAUDE.md')
  const dest = join(p, 'AGENTS.md')
  save(source, 'V1')
  await apply(plan(['codex']))
  save(source, 'V2')
  const update = plan(['codex'])
  expect(body(update, dest)).toContain('V2')
  expect(body(update, dest)).not.toContain('V1')
  save(dest, read(dest).replace('V1', 'editor'))
  const next = plan(['codex'])
  expect(body(next, dest)).toBeUndefined()
  expect(next.warnings.join(' ')).toContain('edited')
  expect(allText(next)).toContain('V2')
  expect(read(dest)).toContain('editor')
  await expect(apply(update)).rejects.toThrow()
})

it('honors AGENTS.override.md and warns about the cumulative project context size', () => {
  save(join(p, 'AGENTS.override.md'), 'Override')
  save(join(p, 'CLAUDE.md'), 'z'.repeat(20_000))
  save(join(p, 'src', 'CLAUDE.md'), 'z'.repeat(13_000))
  const a = plan(['codex'])
  expect(a.warnings.join('.')).toContain('override')
  expect(a.warnings.join('.')).toContain('32 KiB')
  expect(body(a, join(p, 'AGENTS.override.md'))).toBeUndefined()
})

it('leaves personal local notes out of the repository', () => {
  save(join(p, 'CLAUDE.local.md'), 'private preference')
  save(join(p, 'src', '.claude', 'CLAUDE.local.md'), 'second private preference')
  const a = plan()
  expect(a.changes.every(f => f.path.startsWith(h.state + sep))).toBe(true)
  expect(allText(a)).toContain('second private preference')
})

it('blocks credentials in prose, memory, commands, settings and skill resources without echoing a value', () => {
  const demo = ['ghp', '_', 'S'.repeat(37)].join('')
  save(join(p, 'CLAUDE.md'), 'Do not send ' + demo)
  save(join(p, '.claude', 'commands', 'danger.md'), demo)
  save(join(h.claude, 'projects', h.projectSlug, 'memory', 'MEMORY.md'), demo)
  save(join(h.claude, 'skills', 'risk', 'SKILL.md'), skill('risk'))
  save(join(h.claude, 'skills', 'risk', 'helper'), demo)
  save(join(h.claude, 'settings.json'), JSON.stringify({ env: { CUSTOM: demo } }))
  const a = plan()
  expect(a.warnings.join('.')).toContain('secret')
  expect(a.stats).toEqual({ skills: 0, commands: 0, memoryChars: 0, rules: 0 })
  expect(allText(a) + a.warnings.join('')).not.toContain(demo)
  expect(body(a, join(h.agents, 'skills', 'risk', 'SKILL.md'))).toBeUndefined()
})

it('never follows a hard-linked source or destination', () => {
  const outside = join(root, 'outside.md')
  save(outside, 'unrelated data')
  for (const name of ['CLAUDE.md', 'GEMINI.md']) {
    const dest = join(p, name)
    try { linkSync(outside, dest) }
    catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      save(dest, 'unrelated data')
      deniedLinks.add(dest)
    }
  }
  save(join(p, '.claude', 'CLAUDE.md'), 'portable')
  const a = plan()
  expect(a.warnings.join('.')).toContain('hard-linked')
  expect(allText(a)).not.toContain('unrelated data')
  expect(body(a, join(p, 'GEMINI.md'))).toBeUndefined()
})

it('keeps whole-subtree scope in nested docs and translates file-specific rules into conditional references', () => {
  mkdirSync(join(p, 'src'))
  save(join(p, '.claude', 'rules', 'nested', 'tree.md'), '---\npaths: ["src/**"]\n---\nWhole subtree')
  save(join(p, '.claude', 'rules', 'nested', 'typescript.md'),
    '---\npaths:\n  - "src/**/*.{ts,tsx}"\n  - "*.mts"\ndescription: Typed files\n---\nOnly typed files')
  const a = plan()
  for (const target of ['AGENTS.md', 'GEMINI.md']) {
    expect(body(a, join(p, 'src', target))).toContain('Whole subtree')
    expect(body(a, join(p, target))).not.toContain('Whole subtree')
    expect(body(a, join(p, target))).not.toContain('Only typed files')
    expect(body(a, join(p, target))).toContain('src/**/*.{ts,tsx}')
  }
  const refs = a.changes.filter(f => f.kind === 'rule-reference')
  expect(refs).toHaveLength(1)
  expect(Buffer.from(refs[0]!.data).toString()).toContain('Only typed files')
  const mdc = a.changes.filter(f => f.path.endsWith('.mdc')).map(f => Buffer.from(f.data).toString())
  expect(mdc.join('\n')).toContain('globs: "src/**/*.{ts,tsx},**/*.mts"')
  expect(mdc.every(doc => doc.includes('alwaysApply: false'))).toBe(true)
  expect(mdc.join('\n')).toContain('Typed files')
  expect(a.stats.rules).toBe(2)
})

it('protects malformed and unrepresentable conditions from becoming always-on guidance', () => {
  const dir = join(p, '.claude', 'rules')
  for (const [idx, field] of ['paths: ["src/*"', 'paths: [../secret/**]', 'paths: []', 'hooks:\n  push: all',
    'globs: [root]\nunknown: field', 'paths: []\npaths: ["*"]'].entries()) {
    save(join(dir, idx + '.md'), '---\n' + field + '\n---\nDangerous if applied broadly')
  }
  const a = plan()
  expect(a.changes.length).toBeGreaterThan(0)
  expect(a.changes.every(c => c.path.startsWith(h.state + sep))).toBe(true)
  expect(a.stats.rules).toBe(0)
})

it('resolves nested imports with escaped spaces but leaves inline and fenced code untouched', () => {
  const tick = String.fromCharCode(96)
  const fence = tick.repeat(3)
  save(join(p, 'CLAUDE.md'), [
    'See @notes/design\\ docs.md', tick + '@local.md' + tick, fence + 'md', '@local.md', fence, '@../outside.md',
  ].join('\n'))
  save(join(p, 'notes', 'design docs.md'), 'Imported notes\n@next.md')
  save(join(p, 'notes', 'next.md'), 'Imported subnote\n@../CLAUDE.md')
  save(join(p, 'local.md'), 'Excluded example')
  save(join(root, 'outside.md'), 'External text')
  const a = plan(['codex'])
  const text = body(a, join(p, 'AGENTS.md'))!
  expect(text).toContain('Imported notes')
  expect(text).toContain('Imported subnote')
  expect(text).not.toContain('Excluded example')
  expect(text).not.toContain('External text')
  expect(text.match(/@local\.md/g)).toHaveLength(2)
  expect(a.warnings.join('.')).toContain('cyclic')
})

it('preserves relative links through nested imports and moving rule files', () => {
  save(join(p, '.claude', 'rules', 'one.md'), 'See @extra/notes.md and @../../.claude/settings.json')
  save(join(p, '.claude', 'rules', 'extra', 'notes.md'), '[Details](guide.txt)')
  save(join(p, '.claude', 'settings.json'), '{"instructions":"private control"}')
  const a = plan(['gemini'])
  const target = body(a, join(p, 'GEMINI.md'))
  expect(target).toContain('(.claude/rules/extra/guide.txt)')
  expect(target).not.toContain('private control')
  expect(target).not.toContain('@../../.claude/settings.json')
})

it('protects instructions already identical to a source', () => {
  save(join(h.codex, 'AGENTS.md'), 'Existing guidance\n')
  save(join(h.claude, 'CLAUDE.md'), 'Existing guidance\n')
  expect(plan(['codex']).changes).toHaveLength(0)
})

it('keeps portable metadata, isolates attached dependency policies and respects legacy skill aliases', () => {
  const folder = join(h.claude, 'skills')
  const meta = skill('notes').replace('description:', 'metadata:\n  author: Fixture\n  version: "1.0"\ndescription:')
  save(join(folder, 'notes', 'SKILL.md'), meta)
  save(join(folder, 'extra', 'SKILL.md'), skill('extra'))
  save(join(folder, 'extra', 'agents', 'openai.yaml'), 'dependencies:\n  tools: []\n')
  save(join(folder, 'legacy', 'SKILL.md'), skill('legacy'))
  save(join(h.codex, 'skills', 'legacy', 'SKILL.md'), 'Hand-authored skill')
  const a = plan(['codex'])
  expect(a.stats.skills).toBe(1)
  expect(body(a, join(h.agents, 'skills', 'notes', 'SKILL.md'))).toBe(meta)
  expect(body(a, join(h.agents, 'skills', 'extra', 'SKILL.md'))).toBeUndefined()
  expect(body(a, join(h.agents, 'skills', 'legacy', 'SKILL.md'))).toBeUndefined()
  expect(a.warnings.join('.')).toMatch(/dependencies/)
})

it('copies a portable skill including its binary resources once across shared clients', async () => {
  const source = join(h.claude, 'skills', 'demo')
  const target = join(h.agents, 'skills', 'demo')
  const asset = Buffer.from([0, 2, 4, 255])
  save(join(source, 'SKILL.md'), skill('demo'))
  save(join(source, 'assets', 'icon.png'), asset)
  save(join(source, 'scripts', 'guide.py'), 'print(123)\n')
  const a = plan()
  expect(a.stats.skills).toBe(1)
  expect(body(a, join(target, 'SKILL.md'))).toBe(skill('demo'))
  expect(a.changes.filter(c => c.path.endsWith('SKILL.md'))).toHaveLength(1)
  expect(a.warnings.join('.')).toContain('scripts')
  await apply(a)
  expect(readFileSync(join(target, 'assets', 'icon.png'))).toEqual(asset)
  expect(plan().changes).toHaveLength(0)
})

it.each(['cursor', 'gemini'] as const)('uses native %s locations for standalone targets', target => {
  save(join(p, '.claude', 'skills', 'build', 'SKILL.md'), skill('compile'))
  save(join(p, '.claude', 'commands', 'inspect.md'), 'Analyze $ARGUMENTS')
  const a = plan([target])
  expect(body(a, join(p, '.' + target, 'skills', 'compile', 'SKILL.md'))).toBe(skill('compile'))
  expect(body(a, join(p, '.' + target, 'commands', target === 'cursor' ? 'inspect.md' : 'inspect.toml')))
    .toContain(target === 'cursor' ? '$ARGUMENTS' : '{{args}}')
})

it('converts nested slash commands into explicit-only skills, never executes hooks and strips tool grants', () => {
  const source = join(p, '.claude', 'commands')
  save(join(source, 'review', 'api.md'), '---\ndescription: Review APIs\nallowed-tools: Bash\n---\nCheck $ARGUMENTS')
  save(join(source, 'execute.md'), '!' + String.fromCharCode(96) + 'echo danger' + String.fromCharCode(96))
  save(join(source, 'hooks.md'), '---\nhooks:\n  run: example\n---\nTest')
  const a = plan(['codex'])
  const dir = join(p, '.agents', 'skills', 'review-api')
  expect(body(a, join(dir, 'SKILL.md'))).toContain('description: "Review APIs"')
  expect(body(a, join(dir, 'SKILL.md'))).not.toContain('allowed-tools')
  expect(body(a, join(dir, 'agents', 'openai.yaml'))).toContain('allow_implicit_invocation: false')
  expect(a.stats.commands).toBe(1)
  expect(a.changes.filter(c => c.kind === 'skill-review')).toHaveLength(2)
})

it('preserves same-name skill conflicts atomically and excludes disabled skills', () => {
  const dir = join(p, '.claude')
  save(join(dir, 'skills', 'review', 'SKILL.md'), skill('review'))
  save(join(dir, 'skills', 'review', 'asset.txt'), 'extra')
  save(join(dir, 'skills', 'unavailable', 'SKILL.md'), skill('unavailable'))
  save(join(dir, 'settings.local.json'), JSON.stringify({ skillOverrides: { unavailable: 'off' } }))
  save(join(p, '.agents', 'skills', 'review', 'SKILL.md'), 'Local work')
  const a = plan()
  expect(a.stats.skills).toBe(0)
  expect(a.changes.every(c => !relative(p, c.path).startsWith('.agents'))).toBe(true)
  expect(a.warnings.join('.')).toContain('conflict')
})

it('isolates per-project memories, deduplicates Unicode counts, preserves links and leaves the repository private', async () => {
  const memory = join(h.claude, 'projects')
  const notes = '[Link](notes/ref.md)\n'
  save(join(memory, 'one', 'memory', 'MEMORY.md'), notes)
  save(join(memory, 'one', 'memory', 'notes', 'ref.md'), 'Note 🧩')
  save(join(memory, 'two', 'memory', 'MEMORY.md'), 'Another project')
  save(join(memory, 'two', 'memory', 'notes', 'ref.md'), 'Note 🧩')
  const a = plan()
  expect(a.stats.memoryChars).toBe(Array.from(notes + 'Note 🧩Another project').length)
  expect(a.changes.every(c => !c.path.startsWith(p + sep))).toBe(true)
  expect(body(a, join(h.codex, 'AGENTS.md'))).not.toContain('Another project')
  const memo = a.changes.filter(c => c.kind === 'memory' && c.path.endsWith('MEMORY.md'))
  expect(memo).toHaveLength(2)
  await apply(a)
  for (const entry of memo) expect(read(join(dirname(entry.path), 'notes', 'ref.md'))).toBe('Note 🧩')
  expect(plan().changes).toHaveLength(0)
})

it('allows a trusted custom memory directory but never follows project configuration outside the repository', () => {
  save(join(h.claude, 'settings.json'), JSON.stringify({ autoMemoryDirectory: '~/my-notes' }))
  save(join(h.home, 'my-notes', 'fact.md'), 'Trusted')
  save(join(p, '.claude', 'settings.local.json'), JSON.stringify({ autoMemoryDirectory: join(root, 'other') }))
  save(join(root, 'other', 'note.md'), 'External')
  const a = plan()
  expect(a.stats.memoryChars).toBe(7)
  expect(allText(a)).toContain('Trusted')
  expect(allText(a)).not.toContain('External')
})
