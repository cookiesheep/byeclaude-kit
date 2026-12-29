// Local reproduction: node scripts/promo/fixture.mjs
// All transcript prose is synthetic. The two command results are captured from real processes.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveHomes } from '../../packages/cli/dist/core/src/paths.js'
import { CodexClient, isolatedEnvironment, resolveCodexBinary, usingClient, verifyVisible } from '../../packages/cli/dist/core/src/codex-client.js'
import { VERSION } from '../../packages/cli/dist/core/src/version.js'

const location = fileURLToPath(new URL('../../output/promo/proof/',import.meta.url))
mkdirSync(location,{recursive:true})
const folder = realpathSync(location)
const saveTo = join(folder, existsSync(join(folder,'evidence.json'))?'repeat-evidence.json':'evidence.json')
const cli = fileURLToPath(new URL('../../packages/cli/dist/cli/src/main.js',import.meta.url))
const codex = resolveCodexBinary(undefined, folder)
const npmCli = [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
  join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find(path => existsSync(path))
assert.ok(npmCli, 'Need the installed npm CLI next to Node')
const root = realpathSync(mkdtempSync(join(folder, 'run-')))
const project = join(root, 'shop')
const homes = resolveHomes({ env: {}, home: root, project, sqlite: join(root, 'sqlite') })
const env = { ...isolatedEnvironment(root, homes.codex, homes.sqlite),
  PATH: [dirname(process.execPath), join(process.env.SystemRoot || '/usr', process.platform === 'win32' ? 'System32' : 'bin')].join(delimiter),
  npm_config_userconfig: join(root, 'empty-user.ini'), npm_config_globalconfig: join(root, 'empty-global.ini'),
  npm_config_cache: join(root, 'npm-cache'), npm_config_offline: 'true', npm_config_update_notifier: 'false',
  npm_config_audit: 'false', npm_config_fund: 'false', npm_config_loglevel: 'silent', NO_COLOR: '1' }
const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, { flag: 'wx' })
}
const run = (binary, args, expected = 0) => {
  const start = performance.now()
  const child = spawnSync(binary, args, { env, cwd: project, windowsHide: true, timeout: 90000, encoding: 'utf8' })
  const elapsedMs = Math.round(performance.now() - start)
  if (child.error) throw child.error
  if (child.status !== expected) {
    const reason = (child.stderr || child.stdout).replaceAll(root, '[fixture]').trim().slice(0, 450)
    throw Error('Unexpected process exit ' + child.status + '. ' + reason)
  }
  return { stdout: child.stdout.replaceAll('\r\n', '\n').trim(), elapsedMs, exitCode: child.status }
}
const command = (...args) => {
  const result = run(process.execPath, [cli, '--home', root, '--sqlite-home', homes.sqlite,
    '--project', project, ...args, '--json'])
  return { data: JSON.parse(result.stdout), elapsedMs: result.elapsedMs }
}
const title = 'Cart total'
const nextPrompt = 'Add the fee.'
const testText = 'FAIL cart.test.js\nExpected 42, got 40'
const feeText = 'fee = 2'
const memory = 'Cart totals include the fee.'
const sourceFiles = {
  'package.json': JSON.stringify({ name: 'cart-demo', private: true, scripts: { test: 'node cart.test.js' } }, null, 2),
  'cart.js': `const cart = { price: 20, quantity: 2, fee: 2 }
const total = ({ price, quantity }) => price * quantity
module.exports = { cart, total }
`,
  'cart.test.js': `const { cart, total } = require('./cart')
const expected = 42
const actual = total(cart)
if (actual !== expected) {
  console.log('FAIL cart.test.js')
  console.log('Expected ' + expected + ', got ' + actual)
  process.exitCode = 1
} else {
  console.log('PASS cart.test.js')
}
`,
  'inspect.js': `const { cart } = require('./cart')
console.log('fee = ' + cart.fee)
`,
}

try {
  for (const [name, contents] of Object.entries(sourceFiles)) put(join(project, name), contents)
  for (const file of [env.npm_config_userconfig, env.npm_config_globalconfig]) put(file, '')
  const version = run(codex, ['--version']).stdout
  const failure = run(process.execPath, [npmCli, 'test'], 1)
  const inspect = run(process.execPath, ['inspect.js'])
  assert.equal(failure.stdout, testText)
  assert.equal(inspect.stdout, feeText)
  const say = text => ({ type: 'text', text })
  const call = (id, command) => ({ type: 'tool_use', id, name: 'Bash', input: { command } })
  const result = (id, processResult) => ({ type: 'tool_result', tool_use_id: id,
    content: processResult.stdout, is_error: processResult.exitCode !== 0 })
  const transcript = [
    ['user', 'Why is the cart total wrong?'],
    ['assistant', [call('test', 'npm test')]],
    ['user', [result('test', failure)]],
    ['assistant', [say('Rounding ruled out. All inputs are integers.')]],
    ['user', 'Check the fee.'],
    ['assistant', [call('fee', 'node inspect.js')]],
    ['user', [result('fee', inspect)]],
    ['assistant', [say('The total skips the fee.')]],
  ]
  const rows = transcript.map(([role, content], i) => ({
    type: role, uuid: 'row-' + i, parentUuid: i ? 'row-' + (i - 1) : null,
    cwd: project, timestamp: new Date(Date.UTC(2026, 11, 21, 10, 15, i)).toISOString(),
    message: { role, content, ...(role === 'assistant' && { id: 'msg-' + i }) },
  }))
  rows.push({ type: 'custom-title', customTitle: title })
  const source = join(homes.claude, 'projects', homes.projectSlug, 'cart.jsonl')
  const jsonl = rows.map(row => JSON.stringify(row)).join('\n') + '\n'
  put(source, jsonl)
  put(join(dirname(source), 'memory/MEMORY.md'), memory)
  // Home-scoped fixture assets avoid promoting ignored project files from this output directory.
  put(join(homes.claude, 'CLAUDE.md'), 'Run npm test after changing the cart.\n')
  put(join(homes.claude, 'skills/cart-check/SKILL.md'),
    '---\nname: cart-check\ndescription: Check the cart total\n---\nRun npm test.\n')
  put(join(root, '.claude.json'), JSON.stringify({ mcpServers: { demo: { command: 'fixture-only', args: [] } } }))
  const preview = command('migrate', '--codex-bin', codex)
  assert.equal(preview.data.dryRun, true)
  assert.equal(preview.data.stats.sessions, 1)
  assert.ok(!existsSync(homes.codex) && !existsSync(homes.state))
  const apply = command('migrate', '--apply', '--codex-bin', codex)
  console.log(JSON.stringify({ previewMs: preview.elapsedMs, applyMs: apply.elapsedMs, codex: version }))
  assert.equal(apply.data.dryRun, false)
  assert.equal(apply.data.verifiedSessions.length, 1)
  const [id] = apply.data.verifiedSessions
  const receipt = command('receipt', '--id', apply.data.id).data
  assert.deepEqual(receipt.counts, { sessions: 1, skills: 1, mcp: 1, memoryChars: memory.length, coveredLines: 0 })
  for (const value of [id, apply.data.id, root, title, homes.projectSlug]) assert.ok(!JSON.stringify(receipt).includes(value))
  const sessionsDir = join(homes.codex, 'sessions')
  const files = readdirSync(sessionsDir, { recursive: true }).filter(file => file.endsWith(id + '.jsonl'))
  assert.equal(files.length, 1)
  const rollout = readFileSync(join(sessionsDir, files[0]), 'utf8')
  const readback = await usingClient(new CodexClient(codex, root, homes.codex, homes.sqlite), async c => {
    const page = await c.request('thread/list', { cwd: project, limit: 30 })
    const thread = page.data.find(t => t.id === id)
    assert.equal(thread.name, title)
    assert.equal(realpathSync(thread.cwd), project)
    const turns = await c.resume(id, project)
    verifyVisible(rollout, turns, 2)
    const normalized = turns.map(turn => turn.items.map(item => {
      if (item.type === 'userMessage') return { type: item.type, text: item.content.map(block => block.text).join('\n') }
      if (item.type === 'agentMessage') return { type: item.type, text: item.text }
      if (item.type === 'commandExecution') return { type: item.type, command: item.command, output: item.aggregatedOutput }
      return { type: item.type }
    }))
    const history = JSON.stringify(normalized)
    for (const needle of ['Why is the cart total wrong?', 'npm test', 'FAIL cart.test.js', 'Expected 42, got 40',
      'Rounding ruled out. All inputs are integers.', 'Check the fee.', 'node inspect.js', feeText, 'The total skips the fee.']) {
      assert.ok(history.includes(needle), 'Missing "' + needle + '" in native items: ' + normalized.flat().map(item => item.type))
    }
    assert.ok(!history.includes(nextPrompt) && !history.includes(root))
    return { title: thread.name, projectMatched: true, turns: normalized }
  })
  assert.equal(readFileSync(source, 'utf8'), jsonl)
  const proof = {
    fixture: 'Synthetic two-turn Claude Code transcript using actual local test and inspection output.',
    cli: VERSION, codex: version, node: process.version, platform: process.platform,
    timing: { previewMs: preview.elapsedMs, applyMs: apply.elapsedMs,
      scope: 'Separate wall times for the installed CLI preview and apply commands, including process launch. One tiny fixture. Setup, installation, receipt and independent Codex readback excluded.' },
    receipt: receipt.counts, sourceUnchanged: true, nativeReadback: readback,
    nextPrompt, nextPromptSent: false, transcript, sourceFiles,
  }
  const evidence = JSON.stringify(proof, null, 2) + '\n'
  for (const value of [id, apply.data.id, root, homes.projectSlug]) assert.ok(!evidence.includes(value))
  writeFileSync(saveTo, evidence)
  console.log(JSON.stringify({ cli: VERSION, codex: version, timing: proof.timing, receipt: receipt.counts,
    turns: readback.turns.length, matchedToolResults: 2, sourceUnchanged: true, nextPromptSent: false }))
} finally {
  if (dirname(root) === folder && /^run-[\w-]+$/.test(basename(root))) {
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 })
  }
}
