// No model calls. A fresh directory owns every profile, SQLite database and session in this check.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerSources } from './source-loader.mjs'
import { resolveHomes } from '../packages/cli/dist/core/src/paths.js'
import { CodexClient, codexVersion, resolveCodexBinary, usingClient, verifyVisible } from '../packages/cli/dist/core/src/codex-client.js'
import { stateDatabases } from '../packages/cli/dist/core/src/codex-index.js'
import { migrate, recoverSession, revert } from '../packages/cli/dist/core/src/migrate.js'

const hooks = registerSources()
const { branches, encode } = await import('../tests/protocol-samples.ts')
hooks?.deregister()
const exe = resolveCodexBinary()
const cliVersion = codexVersion(exe)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bye-e2e-')))
const project = join(root, 'demo space 迁移')
const homes = resolveHomes({ env: {}, home: root, project, sqlite: join(root, 'sqlite') })
const source = join(homes.claude, 'projects', homes.projectSlug, 'session.jsonl')
const title = 'Synthetic · 跨日'
const body = Buffer.from(encode([...branches.map(row => ({ ...row, cwd: project })), {
  type: 'custom-title', customTitle: title,
}]).replaceAll('\n', '\r\n'))
const opts = { homes, cli: exe, dryRun: false }
const indexPath = join(homes.codex, 'session_index.jsonl')
const rules = join(project, 'AGENTS.md')
const ruleText = Buffer.from('Original rules\r\n')
const dbFile = () => join(homes.sqlite, stateDatabases(homes.sqlite)[0])
const sessionPath = result => result.files.find(file => file.kind === 'codex-session').path
const client = () => new CodexClient(exe, root, homes.codex, homes.sqlite)
const query = id => {
  const db = new DatabaseSync(dbFile(), { readOnly: true })
  try { return db.prepare('SELECT * FROM threads WHERE id=?').get(id) } finally { db.close() }
}
try {
  for (const dir of [project, dirname(source), join(project, '.claude', 'skills', 'checklist')]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(source, body)
  writeFileSync(rules, ruleText)
  writeFileSync(join(project, 'CLAUDE.md'), 'Always check the release notes.\n')
  writeFileSync(join(project, '.claude', 'skills', 'checklist', 'SKILL.md'),
    '---\nname: checklist\ndescription: Release checks\n---\nLook for fixture changes.\n')
  writeFileSync(join(root, '.claude.json'), JSON.stringify({ mcpServers: { demo: { command: 'fixture-only', args: [] } } }))
  const preview = await migrate({ ...opts, dryRun: true })
  assert.equal(preview.dryRun, true)
  assert.equal(preview.stats.sessions, 1)
  assert.equal(existsSync(homes.codex), false)
  assert.equal(existsSync(homes.state), false)
  assert.deepEqual(readFileSync(rules), ruleText)
  const first = await migrate(opts)
  const id = first.verifiedSessions[0]
  assert.ok(id)
  assert.equal(first.stats.skills, 1)
  assert.equal(first.stats.mcp, 1)
  assert.match(readFileSync(rules, 'utf8'), /release notes/)
  const path = sessionPath(first)
  const index = JSON.parse(readFileSync(indexPath, 'utf8'))
  assert.equal(index.id, id)
  assert.equal(index.thread_name, title)
  assert.equal(index.updated_at, '2024-03-01T00:00:04.000Z')
  const entry = query(id)
  assert.equal(entry.title, title)
  assert.equal(entry.rollout_path, path)
  assert.equal(entry.cwd, project)
  assert.equal(entry.created_at, Date.parse('2024-02-29T23:59:54Z') / 1000)
  assert.equal(entry.updated_at, Date.parse('2024-03-01T00:00:04Z') / 1000)
  assert.equal((await migrate(opts)).changed, 0)
  const command = (...args) => execFileSync(process.execPath, [
    'packages/cli/dist/cli/src/main.js', '--home', root, '--sqlite-home', homes.sqlite, '--project', project, ...args, '--json',
  ], { windowsHide: true, encoding: 'utf8', stdio: 'pipe', timeout: 90000 })
  const ticket = command('receipt', '--id', first.id)
  assert.deepEqual(JSON.parse(ticket).counts, { sessions: 1, skills: 1, mcp: 1, memoryChars: 0, coveredLines: 0 })
  for (const privateValue of [id, first.id, root, title, 'demo space', homes.projectSlug]) assert.ok(!ticket.includes(privateValue))
  const cliRepeat = JSON.parse(command('migrate', '--apply', '--codex-bin', exe))
  assert.equal(cliRepeat.changed, 0)
  assert.deepEqual(cliRepeat.verifiedSessions, [])
  console.log('PASS', process.platform, cliVersion, 'packaged CLI, receipt counts and batch privacy')
  console.log('PASS', process.platform, cliVersion, 'dry run, assets, native registration, timeline, duplicate suppression')

  const reverse = await migrate({ ...opts, targets: ['claude'], sessions: [path] })
  const back = reverse.files.find(f => f.kind === 'claude-session')
  assert.ok(back)
  assert.match(readFileSync(back.path, 'utf8'), /second turn/)
  assert.ok(readFileSync(back.path, 'utf8').includes(title))
  const recovery = join(root, 'original.jsonl')
  const recovered = await recoverSession(homes, path, id, recovery, false)
  assert.deepEqual(readFileSync(recovery), body)
  await revert(homes, { id: recovered.id, dryRun: false })
  await revert(homes, { id: reverse.id, dryRun: false })
  assert.equal(existsSync(back.path), false)
  assert.ok((await revert(homes, { id: first.id, dryRun: true })).changed)
  assert.ok(existsSync(path))
  await revert(homes, { id: first.id, dryRun: false })
  assert.deepEqual(readFileSync(rules), ruleText)
  assert.deepEqual(readFileSync(source), body)
  assert.equal(existsSync(path), false)
  assert.equal(existsSync(indexPath), false)
  if (stateDatabases(homes.sqlite).length) assert.equal(query(id), undefined)
  console.log('PASS reverse projection and byte recovery, dry-run revert, snapshot restore')

  // Start with a real already-initialized database and a short competing SQLite writer.
  mkdirSync(homes.codex, { recursive: true })
  mkdirSync(homes.sqlite, { recursive: true })
  await usingClient(client(), c => c.request('thread/list', { limit: 1 }))
  const existing = '{"id":"old","thread_name":"Keep other names","updated_at":"2024-01-01T00:00:00Z"}\r\n'
  writeFileSync(indexPath, existing)
  const lock = new DatabaseSync(dbFile())
  lock.exec('BEGIN IMMEDIATE')
  let held = true
  function release() {
    if (!held) return
    held = false
    try { lock.exec('ROLLBACK') } finally { lock.close() }
  }
  const unlock = setTimeout(release, 3500)
  const second = await migrate(opts).finally(() => { clearTimeout(unlock); release() })
  assert.equal(second.verifiedSessions[0], id)
  const later = '{"id":"later","thread_name":"Future","updated_at":"2024-03-02T00:00:00Z"}\n'
  appendFileSync(indexPath, later)
  await revert(homes, { id: second.id, dryRun: false })
  assert.equal(readFileSync(indexPath, 'utf8'), existing + later)
  assert.equal(query(id), undefined)
  console.log('PASS existing SQLite store, competing writer, unrelated JSONL names retained')

  const final = await migrate(opts)
  assert.equal(final.verifiedSessions[0], id)
  const original = readFileSync(path, 'utf8')
  await usingClient(client(), async c => {
    const page = await c.request('thread/list', { cwd: project, limit: 30 })
    const thread = page.data.find(t => t.id === id)
    assert.ok(thread, 'Missing thread in native cwd picker')
    assert.equal(thread.name, title)
    assert.equal(realpathSync(thread.cwd), project)
    const turns = await c.resume(id, project)
    verifyVisible(original, turns, 2)
    const history = JSON.stringify(turns)
    for (const fragment of ['second turn', 'finished', 'retry', 'first done']) assert.ok(history.includes(fragment))
    assert.ok(!history.includes('discarded'))
  })
  await usingClient(client(), async c => {
    verifyVisible(original, await c.resume(id, project), 2)
  })
  appendFileSync(rules, '\nManual edits\n')
  await assert.rejects(revert(homes, { id: final.id, dryRun: false }))
  assert.match(readFileSync(rules, 'utf8'), /Manual edits/)
  assert.ok(query(id))
  assert.deepEqual(readFileSync(source), body)
  console.log('PASS real picker, title, cwd, two turns and tools after restart, edited files protected')
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 })
}
