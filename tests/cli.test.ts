import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { runCli } from '../packages/cli/src/run.js'
import { parseOptions, migration, profile, protection } from '../packages/cli/src/options.js'
import { clipboardCommands, reportPreview } from '../packages/cli/src/ticket.js'
import { clean, failure } from '../packages/cli/src/present.js'
import { VERSION, resolveHomes } from '../packages/core/src/index.js'
import { branches, encode } from './protocol-samples.js'

let home: string
let project: string
const marker = 'Do not show project context outside this fixture.'
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bc-cli-'))
  project = join(home, 'private-alpaca-42')
  mkdirSync(project)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(home, { force: true, recursive: true, maxRetries: 5 })
})
function inputs() { return ['--home', home, '--project', project] }
async function run(args: string[], input = '', tty = false) {
  const out: string[] = [], err: string[] = []
  const status = await runCli([...inputs(), ...args], {
    write: s => out.push(s), error: e => err.push(e), tty, input: Readable.from([input]),
  })
  return { status, out: out.join('\n'), err: err.join('\n') }
}
async function json(args: string[], code = 0) {
  const result = await run([...args, '--json'])
  expect(result.err).toBe('')
  expect(result.status, result.out).toBe(code)
  expect(result.out.split('\n')).toHaveLength(1)
  expect(result.out).not.toContain('private-alpaca-42')
  expect(result.out).not.toContain(marker)
  expect(result.out).not.toContain('bc-cli-')
  return JSON.parse(result.out)
}
function skill() {
  const folder = join(project, '.claude/skills/outline')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: outline\ndescription: Outline notes\n---\nTest fixture.\n')
}

it('never prompts on redirected input and reports both aliases', async () => {
  expect((await run([])).out).toContain('alias: byeclaude')
  expect((await json(['--version'])).version).toBe(VERSION)
  expect((await run(['-v'])).out).toBe(VERSION)
  expect((await json(['--help'])).help).toContain('--confirm-report')
})
it.each([
  ['audit', '--apply'], ['audit', 'shield'], ['migrate', '--to', 'unknown'],
  ['migrate', '--apply', '--dry-run'], ['migrate', '--source', 'a', '--all-projects'],
  ['migrate', '--to', 'gemini', '--sessions-only'], ['migrate', '--relocate'],
  ['migrate', '--source', 'x', '--assets-only'], ['migrate', '--to', 'claude', '--assets-only'],
  ['migrate', '--opencode-format', 'v1'], ['migrate', '--to', 'cursor', '--source', 'x'],
  ['migrate', '--provider', 'custom/path'], ['migrate', '--sessions-only', '--include-assets'],
  ['shield', '--edge-only'], ['shield', '--apply', '--check'], ['shield', '--year', 'latest'],
  ['shield', '--artifact', 'p', '--apply'], ['shield', '--headers'], ['shield', '--badge', 'example/kit'],
  ['shield', '--site', 'abc', '--edge-only', '--holder', 'Lab'], ['revert', '--list', '--apply'],
  ['recover', '--id', 'x'], ['check'], ['revert', '--id', 'a', '--id', 'b'], ['nonexistent'],
  ['--interactive'], ['wizard'], ['migrate', '--source', ''], ['migrate', '--typo'],
].map(args => ({ args })))('rejects conflicting or invalid arguments $args', async ({ args }) => {
  expect((await json(args, 2)).error).toBeTruthy()
  expect(readdirSync(home)).toEqual(['private-alpaca-42'])
})
it('uses the specified home in isolation and scopes explicit inputs narrowly', () => {
  vi.stubEnv('CODEX_HOME', join(project, 'other'))
  const parse = (...args: string[]) => parseOptions([...inputs(), ...args], false).v
  const v = parse('migrate', '--archive', 'one', '--archive', 'two')
  const homes = profile(v)
  expect(homes.codex).toBe(join(home, '.codex'))
  expect(migration(homes, v)).toMatchObject({ history: false, assets: false, archives: ['one','two'] })
  expect(migration(homes, parse('migrate', '--source', 'a', '--source', 'b', '--to', 'opencode', '--opencode-format', 'v1')))
    .toMatchObject({ history: true, sessions: ['a','b'], assets: false, openCodeFormat: 'v1' })
  expect(protection(homes, parse('shield', '--scope', 'src', '--holder', 'Lab', '--year', '2020')))
    .toMatchObject({ dryRun: true, scope: 'src', holder: 'Lab', year: 2020 })
})
it('defaults to a hash-only plan then protects an edited file against revert', async () => {
  writeFileSync(join(project, 'CLAUDE.md'), marker)
  const args = ['migrate', '--assets-only', '--to', 'codex,gemini,cursor']
  const preview = await json(args)
  expect(preview).toMatchObject({ dryRun: true, id: null, changed: 3, verifiedSessions: [] })
  expect(preview.files[0]).toMatchObject({ beforeHash: null, afterHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
  expect(readdirSync(project)).toEqual(['CLAUDE.md'])
  const { id } = await json([...args, '--apply'])
  expect((await json([...args, '--apply'])).changed).toBe(0)
  expect((await json(['revert', '--list'])).snapshots).toEqual([
    { id, kind: 'migration', files: 3, status: 'committed', createdAt: expect.any(String) },
  ])
  expect((await json(['revert', '--id', id])).dryRun).toBe(true)
  writeFileSync(join(project, 'GEMINI.md'), 'manual edit')
  expect((await json(['revert', '--apply', '--id', id], 3)).error).toMatch(/edited|changed/)
  expect(readFileSync(join(project, 'GEMINI.md'), 'utf8')).toBe('manual edit')
  expect(existsSync(join(project, 'AGENTS.md'))).toBe(true)
})
it('keeps dashboard reporting optional, origin-bound, replay-safe and separate from local art', async () => {
  skill()
  const fetcher = vi.fn(async () => Response.json({ accepted: true, duplicate: true }))
    .mockResolvedValueOnce(Response.json({ accepted: true, duplicate: false }, { status: 201 }))
  vi.stubGlobal('fetch', fetcher)
  const { id } = await json(['migrate', '--assets-only', '--apply'])
  const output = join(home, 'pictures')
  const args = ['receipt', '--id', id, '--out', output]
  const receipt = await json(args)
  expect(receipt.counts).toEqual({ sessions: 0, skills: 1, mcp: 0, memoryChars: 0, coveredLines: 0 })
  expect(receipt.files).toHaveLength(3)
  expect(Object.keys(receipt.copy)).toEqual(['X', '小红书', 'V2EX', 'HN'])
  expect(JSON.stringify(receipt)).not.toContain(id)
  for (const file of readdirSync(output)) {
    const content = readFileSync(join(output, file))
    expect(content.includes('private-alpaca-42')).toBe(false)
    expect(content.includes(id)).toBe(false)
  }
  expect((await json(args)).files).toEqual(receipt.files)
  const report = ['receipt', '--id', id, '--observatory', 'https://example.org']
  const preview = await json([...report, '--preview-report'])
  expect(preview.body).toEqual({ batch: expect.any(String), version: 1, sessions: 0, skills: 1 })
  expect(preview.body.batch).not.toBe(id)
  expect((await json([...report, '--preview-report'])).confirm).toEqual(preview.confirm)
  await json([...report, '--confirm-report', 'wrong'], 2)
  await json([...report, '--confirm-report', preview.confirm, '--dry-run'], 2)
  await json(['receipt','--observatory','https://example.net','--confirm-report',preview.confirm], 2)
  expect(fetcher).not.toHaveBeenCalled()
  const consent = [...report,'--confirm-report',preview.confirm]
  expect(await json(consent)).toEqual({ sent: true, status: 201, duplicate: false })
  expect(await json(consent)).toEqual({ sent: true, status: 200, duplicate: true })
  expect((await run(consent)).out).toMatch(/already counted/i)
  expect(fetcher).toHaveBeenCalledWith('https://example.org/v1/reports', expect.objectContaining({
    method: 'POST', body: JSON.stringify(preview.body), redirect: 'error', credentials: 'omit',
  }))
  writeFileSync(join(output, 'breakup-receipt.txt'), 'manual')
  await json(args, 2)
  expect(readFileSync(join(output, 'breakup-receipt.txt'), 'utf8')).toBe('manual')
  expect((await json(['revert', '--apply'])).id).toBe(id)
  await json(args, 2)
  expect((await json(['revert','--list'])).snapshots).toHaveLength(1)
}, 30000)
it('accepts only a bounded positive acknowledgement for the actual status', async () => {
  skill()
  const { id } = await json(['migrate', '--assets-only', '--apply'])
  const report = ['receipt', '--id', id, '--observatory', 'https://example.org']
  const { confirm } = await json([...report, '--preview-report'])
  const submit = [...report, '--confirm-report', confirm]
  const headers = { 'content-type': 'application/json' }
  const duplicate = { accepted: true, duplicate: true }
  const cancelled = vi.fn()
  const long = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify(duplicate)))
      controller.enqueue(new Uint8Array(1025).fill(32))
    },
    cancel: cancelled,
  })
  for (const response of [
    new Response('<html>' + marker + '</html>', { headers: { 'content-type': 'text/html' } }),
    new Response(JSON.stringify(duplicate)),
    new Response(null, { status: 202 }),
    new Response(null, { status: 204 }),
    new Response(null, { status: 200, headers }),
    new Response('{', { headers }),
    new Response('{"accepted":false,"accepted":true,"duplicate":true}', { headers }),
    Response.json({ ...duplicate, extra: marker }),
    Response.json({ accepted: false, duplicate: true }),
    Response.json({ accepted: true, duplicate: false }),
    Response.json(duplicate, { status: 201 }),
    Response.json(duplicate, { status: 400 }),
    Response.json(duplicate, { headers: { 'content-length': '1048576' } }),
    new Response(long, { headers }),
  ]) {
    vi.stubGlobal('fetch', vi.fn(async () => response))
    const failure = await json(submit, 2)
    expect(failure.sent).toBeUndefined()
    expect(failure.error).toContain('Retry the same batch')
  }
  expect(cancelled).toHaveBeenCalledOnce()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{ "duplicate":false, "accepted":true }\n', {
    status: 201, headers: { 'content-type': 'application/json; charset=UTF-8' },
  })))
  expect((await run(submit)).out).toMatch(/report accepted/i)
})
it('uses trusted Linux clipboard utilities with only display and locale settings', () => {
  const bin = (dir: string) => {
    mkdirSync(dir, { recursive: true })
    for (const file of ['wl-copy','xclip']) writeFileSync(join(dir, file), 'inert fixture', { mode: 0o755 })
    return dir
  }
  const installed = bin(join(home, 'outside'))
  const unsafe = [bin(join(project,'bin')), bin(join(home,'node_modules/.bin'))]
  vi.stubEnv('PATH', [...unsafe, installed].join(delimiter))
  vi.stubEnv('DISPLAY', ':123')
  vi.stubEnv('WAYLAND_DISPLAY', 'wayland-9')
  vi.stubEnv('TEST_PRIVATE_SETTING', marker)
  const { commands, env } = clipboardCommands(project, 'linux')
  expect(commands).toEqual([
    [realpathSync.native(join(installed, 'wl-copy')), []],
    [realpathSync.native(join(installed, 'xclip')), ['-selection', 'clipboard']],
  ])
  expect(env).toMatchObject({ DISPLAY: ':123', WAYLAND_DISPLAY: 'wayland-9' })
  expect(Object.keys(env).every(key => ['DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','XAUTHORITY','HOME',
    'LC_ALL','LC_CTYPE','LANG'].includes(key))).toBe(true)
  vi.stubEnv('PATH', unsafe.join(delimiter))
  expect(clipboardCommands(project, 'linux').commands).toHaveLength(0)
})
it('only reports to an explicit HTTPS origin or loopback and binds consent to the exact counts', () => {
  const counts = { sessions: 1, skills: 2, mcp: 3, memoryChars: 4, coveredLines: 5 }
  const id = randomUUID()
  const origin = 'http://127.0.0.1:5555'
  for (const url of [undefined, 'http://example.org', 'https://example.org/path', 'https://user@example.org', 'https://example.org?q=a']) {
    expect(() => reportPreview(counts, id, url)).toThrow()
  }
  expect(() => reportPreview(counts, undefined, origin)).toThrow()
  expect(() => reportPreview({ ...counts, sessions: 0, skills: 0 }, id, origin)).toThrow()
  expect(reportPreview(counts, id, origin).confirm).not.toEqual(reportPreview({ ...counts, sessions: 2 }, id, origin).confirm)
})
it('offers guided steps in order, keeps previews inert and does not send optional analytics', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  writeFileSync(join(project, 'CLAUDE.md'), marker)
  const preview = await run(['--interactive'], '2\ncodex\nno\nno\n')
  expect(preview.status, preview.out + preview.err).toBe(0)
  expect(preview.out).toMatch(/MIGRATE[\s\S]+AUDIT[\s\S]+SHIELD[\s\S]+BREAKUP RECEIPT/)
  expect(preview.out).not.toContain(marker)
  expect(preview.out).toContain('No receipt generated')
  expect(readdirSync(project)).toEqual(['CLAUDE.md'])
  const result = await run([], '2\ncodex\nyes\nno\n\n', true)
  expect(result.status, result.err).toBe(0)
  expect(result.out).toContain('COUNTS ONLY')
  expect(existsSync(join(project, 'AGENTS.md'))).toBe(true)
  expect(fetcher).not.toHaveBeenCalled()
})
it('never treats EOF or other replies as authorization', async () => {
  writeFileSync(join(project, 'CLAUDE.md'), marker)
  expect((await run(['--interactive'], '2\ncodex\n')).status).toBe(2)
  expect((await run(['--interactive'], '2\ncodex\ny\nno\n')).status).toBe(0)
  expect(readdirSync(project)).toEqual(['CLAUDE.md'])
})
it('audits offline, checks and applies owned scopes, handles artifact failures and site-only policies', async () => {
  writeFileSync(join(project, 'settings.local.json'), JSON.stringify({ permissions: { deny: ['Read(*)'] } }))
  const source = join(project, 'own.ts')
  writeFileSync(source, 'const original = 1\n')
  expect((await json(['audit'])).findings.some((f: {code:string}) => f.code === 'BROAD_DENY')).toBe(true)
  expect((await json(['shield','--check'], 1)).compliant).toBe(false)
  expect((await json(['shield','--apply'], 1)).blockers.length).toBeGreaterThan(0)
  const { id } = await json(['shield','--apply','--holder','Lab','--confirm-rights'])
  expect((await json(['shield','--check'])).compliant).toBe(true)
  const report = await json(['receipt','--shield-id',id])
  expect(report.counts.coveredLines).toBe(1)
  await json(['revert','--id',id,'--apply'])
  expect(readFileSync(source, 'utf8')).toBe('const original = 1\n')
  const site = join(project, 'www')
  const edge = ['shield','--edge-only','--site','www','--block-search']
  expect((await json(edge)).changed).toBe(11)
  expect(existsSync(site)).toBe(false)
  await json([...edge,'--apply'])
  expect((await json([...edge,'--check'])).changed).toBe(0)
  expect(existsSync(join(project,'LICENSE'))).toBe(false)
  expect(readFileSync(join(site,'robots.txt'),'utf8')).toContain('Claude-SearchBot')
  const artifact = join(home,'inspect.json')
  writeFileSync(artifact, '[{}]')
  expect((await json(['shield','--artifact',artifact], 1)).valid).toBe(false)
}, 30000)
it('recovers original bytes from an immutable OpenCode projection and a separate record', async () => {
  const source = join(home,'input.jsonl')
  const projectionDir = join(home, 'opencode')
  const target = join(home,'restored.jsonl')
  writeFileSync(source, encode(branches))
  const exported = await json(['migrate','--to','opencode','--source',source,'--out',projectionDir,'--apply'])
  expect(exported.stats.openCodeExports).toBe(1)
  const file = readdirSync(projectionDir)[0]!
  const args = ['recover','--id',file.slice(0,-5),'--source',join(projectionDir,file),'--out',target]
  expect((await json(args)).dryRun).toBe(true)
  expect(existsSync(target)).toBe(false)
  await json([...args,'--apply'])
  expect(readFileSync(target)).toEqual(readFileSync(source))
})
it('filters terminal control sequences and never echoes invalid JSON or native paths in errors', () => {
  expect(clean('\u001b[31mred\u001b[0m\u202e')).toBe('red�')
  expect(failure(new SyntaxError(marker)).error).not.toContain(marker)
  expect(failure(new Error('ENOENT ' + resolveHomes({home, env:{}}).state)).error).not.toContain(home)
})

it('keeps redirected desktop and telemetry checks inside an explicit home', async () => {
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://example.org')
  const data = await json(['audit'])
  expect(data.findings.map((f: {code:string}) => f.code)).not.toContain('GATEWAY_TELEMETRY')
})
