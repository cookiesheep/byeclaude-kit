import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { mergeJson, mergeToml, parseSettings } from '../packages/core/src/mcp-edit.js'
import { planMcp, type McpPlan } from '../packages/core/src/mcp.js'
import { resolveHomes, type Homes } from '../packages/core/src/paths.js'
import { isolatedEnvironment } from '../packages/core/src/codex-client.js'
import { looksSensitive, variableName } from '../packages/core/src/sensitive.js'

const roots: string[] = []
function fixture(): Homes {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'mcp-check-')))
  roots.push(root)
  const home = join(root, 'config')
  const project = join(root, 'books 项目')
  mkdirSync(project)
  return resolveHomes({ home, project, env: {} })
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

const names = ['codex', 'gemini', 'cursor'] as const
const ref = (name: string) => '$' + '{' + name + '}'
const sample = {
  shell: { type: 'stdio', command: 'node', args: ['library.js', '--limit', '2'],
    env: { MCP_TOKEN: ref('MCP_TOKEN'), DEBUG: 'off' } },
  'remote.dev': { type: 'http', url: 'https://example.org/tools', headers: {
    Authorization: 'Bearer ' + ref('SERVICE_TOKEN'), 'X-Region': 'east', 'X-Api-Key': ref('HEADER_KEY') } },
  events: { type: 'sse', url: 'https://example.org/events' },
}

function put(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
}
function materialize(plan: McpPlan) {
  for (const change of plan.changes) put(change.path, change.data)
}
function content(plan: McpPlan, path: string) {
  const found = plan.changes.find(item => item.path === path)
  if (!found) throw Error('Expected a configuration file')
  return String(found.data)
}

it('keeps environment names symbolic without resolving them and isolates settings by scope', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: sample, projects: {
    [h.project]: { mcpServers: { localOnly: { command: 'project-local' } } },
    [join(h.home, 'other')]: { mcpServers: { ignored: { command: 'unrelated-project' } } },
  } })
  put(join(h.project, '.mcp.json'), { mcpServers: { team: { command: 'team-binary' } } })
  const plan = planMcp(h, names)
  expect(plan.stats).toEqual({ mcp: 4, blocked: 0 })
  expect(plan.changes).toHaveLength(9)
  expect(plan.changes.every(item => item.beforeHash === null && !existsSync(item.path))).toBe(true)
  const userConfig = content(plan, join(h.codex, 'config.toml'))
  expect(userConfig).toContain('[mcp_servers."remote.dev"]')
  expect(userConfig).toContain('env_vars = ["MCP_TOKEN"]')
  expect(userConfig).toContain('env = { DEBUG = "off" }')
  expect(userConfig).toContain('bearer_token_env_var = "SERVICE_TOKEN"')
  expect(userConfig).toContain('http_headers = { X-Region = "east" }')
  const headerVariable = sample['remote.dev'].headers['X-Api-Key'].slice(2, -1)
  expect(userConfig).toContain('env_http_headers = { X-Api-Key = ' + JSON.stringify(headerVariable) + ' }')
  expect(userConfig).not.toContain('events')
  expect(userConfig.match(/enabled = false/g)).toHaveLength(2)
  const gemini = JSON.parse(content(plan, join(h.gemini, 'settings.json'))).mcpServers
  expect(gemini['remote.dev'].httpUrl).toBe(sample['remote.dev'].url)
  expect(gemini.events.url).toBe(sample.events.url)
  expect(gemini.shell.trust).toBe(false)
  expect(gemini.shell.env.MCP_TOKEN).toBe(ref('MCP_TOKEN'))
  const cursor = JSON.parse(content(plan, join(h.cursor, 'mcp.json'))).mcpServers
  expect(cursor['remote.dev'].headers.Authorization).toBe('Bearer ' + ref('env:SERVICE_TOKEN'))
  expect(cursor.shell.env.MCP_TOKEN).toBe(ref('env:MCP_TOKEN'))
  expect(content(plan, join(h.project, '.codex', 'config.toml'))).toContain('team-binary')
  expect(JSON.stringify(plan)).not.toContain('unrelated-project')
  for (const item of plan.changes) {
    expect(item.path.startsWith(h.state)).toBe(String(item.data).includes('project-local'))
    expect(item.path.startsWith(h.project)).toBe(String(item.data).includes('team-binary'))
  }
  materialize(plan)
  expect(planMcp(h, names).changes).toHaveLength(0)
})

it('imports settings, disabled state and the selected project without enabling hooks', () => {
  const h = fixture()
  put(join(h.claude, 'settings.custom.json'), { mcpServers: { global: { command: 'user-tool' } },
    hooks: { Before: 'never-copy-hook' } })
  put(join(h.project, '.claude', 'settings.json'), { mcpServers: { shared: { command: 'workspace' } } })
  put(join(h.project, '.claude', 'settings.local.json'), {
    mcpServers: { onlyHere: { command: 'private-tool' } }, disabledMcpServers: ['global'],
  })
  const plan = planMcp(h, ['codex'])
  expect(plan.changes).toHaveLength(3)
  expect(plan.stats.mcp).toBe(1)
  expect(plan.changes.filter(change => change.kind === 'mcp-review')).toHaveLength(2)
  expect(JSON.stringify(plan)).not.toContain('never-copy-hook')
  expect(plan.warnings.join(' ')).toMatch(/Hooks/)
})

it('preserves highest precedence definitions as whole servers including local overrides', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: { one: { command: 'old-scope' }, two: { command: 'user-scope' } },
    projects: { [h.project]: { mcpServers: { one: { command: 'private-scope' } } } } })
  put(join(h.project, '.mcp.json'), { mcpServers: { one: { command: 'lower-scope' }, two: { command: 'team-scope' } } })
  const plan = planMcp(h, ['cursor'])
  expect(plan.changes).toHaveLength(2)
  expect(content(plan, join(h.project, '.cursor', 'mcp.json'))).toContain('team-scope')
  expect(JSON.stringify(plan)).not.toMatch(/lower-scope|old-scope|user-scope/)
  expect(plan.warnings.join(' ')).toMatch(/precedence/)
})

it('keeps gitignored project servers in private drafts', () => {
  const h = fixture()
  execFileSync('git', ['init', '--quiet', h.project])
  put(join(h.project, '.gitignore'), '.mcp.json\n')
  put(join(h.project, '.mcp.json'), { mcpServers: { fixture: { command: 'ignored-binary' } } })
  const plan = planMcp(h, ['cursor'])
  expect(plan.changes).toHaveLength(1)
  expect(plan.changes[0]?.path.startsWith(h.state)).toBe(true)
  expect(plan.stats.mcp).toBe(0)
})

it('respects a parent repository ignore policy when invoked in a nested workspace', () => {
  const parent = fixture()
  execFileSync('git', ['init', '--quiet', parent.project])
  const h = resolveHomes({ home: parent.home, project: join(parent.project, 'packages', 'nested'), env: {} })
  put(join(parent.project, '.gitignore'), '**/.mcp.json\n**/.claude/settings.json\n')
  put(join(h.project, '.mcp.json'), { mcpServers: { a: { command: 'one' } } })
  put(join(h.project, '.claude', 'settings.json'), { mcpServers: { b: { command: 'two' } } })
  const plan = planMcp(h, names)
  expect(plan.changes).toHaveLength(3)
  expect(plan.changes.every(item => item.kind === 'mcp-review' && item.path.startsWith(h.state))).toBe(true)
  expect(plan.stats.mcp).toBe(0)
  for (const item of plan.changes) {
    expect(item.data).toContain('one')
    expect(item.data).toContain('two')
  }
  put(join(parent.project, '.gitignore'), '**/.mcp.json\n')
  const split = planMcp(h, ['codex'])
  const shared = content(split, join(h.project, '.codex', 'config.toml'))
  expect(shared).toContain('[mcp_servers.b]')
  expect(shared).not.toContain('[mcp_servers.a]')
  expect(split.stats.mcp).toBe(1)
})

it('isolates MCP references to personal locations without exposing them in shared configs or diagnostics', () => {
  const h = fixture()
  const username = 'synthetic-operator'
  const win = ['C:', 'Users', username].join('\\')
  const mac = ['', 'Users', username, 'private'].join('/')
  const linux = ['', 'home', username, 'data'].join('/')
  put(join(h.project, '.mcp.json'), { mcpServers: {
    portable: { command: 'worker', args: ['./program.js'] },
    desktop: { command: win + '\\worker.exe' },
    root: { command: 'worker', cwd: win },
    documents: { command: 'worker', args: ['--workdir=' + mac] },
    variable: { command: 'worker', env: { DATA_DIR: linux } },
    custom: { command: 'worker', args: ['--config', join(h.home, 'config.json')] },
  } })
  const plan = planMcp(h, names)
  expect(plan.stats).toEqual({ mcp: 1, blocked: 0 })
  expect(plan.changes.filter(item => item.kind === 'mcp')).toHaveLength(3)
  const drafts = plan.changes.filter(item => item.kind === 'mcp-review')
  expect(drafts).toHaveLength(3)
  expect(plan.warnings.join(' ')).not.toContain(username)
  for (const item of plan.changes) {
    expect(item.path.startsWith(h.state)).toBe(item.kind === 'mcp-review')
    expect(String(item.data).includes(username)).toBe(item.kind === 'mcp-review')
  }
  expect(content(plan, join(h.project, '.codex', 'config.toml'))).toContain('portable')
  expect(drafts.find(item => item.path.endsWith('.toml'))?.data).toContain('mcp_servers.root')
  expect(drafts.find(item => item.path.endsWith('.toml'))?.data).toContain('mcp_servers.custom')
})

it('keeps MCP private when a Git marker exists but ignore policy cannot be checked', () => {
  const h = fixture()
  put(join(h.project, '.git'), 'gitdir: unavailable\n')
  put(join(h.project, '.mcp.json'), { mcpServers: { one: { command: 'fixture' } } })
  vi.stubEnv('PATH', '')
  try {
    const plan = planMcp(h, names)
    expect(plan.changes).toHaveLength(3)
    expect(plan.stats.mcp).toBe(0)
    expect(plan.changes.every(item => item.kind === 'mcp-review' && item.path.startsWith(h.state))).toBe(true)
  } finally { vi.unstubAllEnvs() }
})

it('does not migrate opaque helpers, aliases, WebSocket or shell expressions as ordinary servers', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: {
    ws: { type: 'ws', url: 'wss://example.org/example' },
    helper: { type: 'http', url: 'https://example.org/example', headersHelper: 'ignored' },
    shell: { command: 'bash', args: ['-c', 'ignored'] },
    opts: { command: 'node', env: { NODE_OPTIONS: '--require ./script' } },
    reassigned: { command: 'worker', env: { MCP_TOKEN: ref('ALIAS') } },
    bad: { command: 'worker', args: [null] },
    fallback: { command: 'worker', args: [ref('SERVER:-fallback')] },
  } })
  const plan = planMcp(h, ['codex'])
  expect(plan.stats).toEqual({ mcp: 0, blocked: 7 })
  expect(plan.changes).toHaveLength(0)
  expect(planMcp(h, ['cursor']).stats.mcp).toBe(1)
})

it('retains an existing table and adds a later server without duplicates or formatting resets', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: sample })
  materialize(planMcp(h, names))
  put(h.claudeJson, { mcpServers: { ...sample, later: { command: 'new' } } })
  const next = planMcp(h, names)
  expect(next.stats.mcp).toBe(1)
  expect(next.changes).toHaveLength(3)
  for (const change of next.changes) {
    expect(change.beforeHash).toMatch(/^[a-f0-9]{64}$/)
    expect(readFileSync(change.path, 'utf8')).not.toContain('later')
    expect(String(change.data).match(/library\.js/g)).toHaveLength(1)
  }
  materialize(next)
  expect(planMcp(h, names).changes).toHaveLength(0)
})

it('blocks credential-bearing servers and reports no names, values, paths or data from rejected servers', () => {
  const h = fixture()
  const secret = 'synthetic-' + 'confidential'
  const secretUrl = 'https://example.org/run?' + 'token=' + secret
  put(h.claudeJson, { mcpServers: {
    inEnv: { command: 'ignored', env: { SERVICE_API_KEY: secret } },
    inHeaders: { url: 'https://example.org/tools', headers: { Authorization: 'Bearer ' + secret } },
    inArgs: { command: 'ignored', args: ['--api-key', secret] },
    equals: { command: 'ignored', args: ['--token=' + secret] },
    inUrl: { url: secretUrl },
    inAuth: { url: 'https://fixture:' + secret + '@example.org' },
    encoded: { url: 'https://example.org/run?%74oken=' + secret },
    nested: { command: 'ignored', metadata: { clientSecret: secret } },
    inKey: { command: 'ignored', env: { USER_ID: 'gh' + 'p_' + 'a'.repeat(36) } },
    notice: { command: 'ignored', env: { PASSWORD: ref('NEVER_SET:-' + secret) } },
  } })
  const plan = planMcp(h, names)
  expect(plan.stats).toEqual({ mcp: 0, blocked: 10 })
  expect(plan.changes).toEqual([])
  expect(plan.warnings.join(' ')).toMatch(/credentials/)
  expect(JSON.stringify(plan)).not.toContain(secret)
  expect(JSON.stringify(plan)).not.toContain('inHeaders')
  expect(JSON.stringify(plan)).not.toContain(h.home)
})

it('blocks already-sensitive or malformed destinations before they enter a plan', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: sample })
  put(join(h.codex, 'config.toml'), 'client_' + 'secret = "private-value"\n')
  put(join(h.gemini, 'settings.json'), '{"mcpServers":{},"mcpServers":{}}')
  put(join(h.cursor, 'mcp.json'), { mcpServers: [] })
  const plan = planMcp(h, names)
  expect(plan.changes).toEqual([])
  expect(JSON.stringify(plan)).not.toContain('private-value')
})

it('recognizes explicit env references and sensitive assignments in free text and binary buffers', () => {
  for (const text of ['TOKEN=' + 'opaque', 'service-token: ' + 'opaque', 'export API_' + 'KEY="opaque"',
    'Bearer ' + 'x'.repeat(24), '--password ' + 'synthetic', '-----BEGIN ' + 'PRIVATE KEY-----',
    'https://user:' + 'password@example.org', 'sk' + '-ant-' + 'z'.repeat(32), 'AK' + 'IA' + 'X'.repeat(16)]) {
    expect(looksSensitive(text)).toBe(true)
    expect(looksSensitive(Buffer.from(text))).toBe(true)
    expect(looksSensitive(Buffer.from('\ufeff' + text, 'utf16le'))).toBe(true)
  }
  for (const token of ['$NAME', ref('NAME'), '%NAME%', ref('env:NAME')]) {
    expect(variableName(token)).toBe('NAME')
    expect(looksSensitive('token = "' + token + '"')).toBe(false)
  }
  expect(looksSensitive('This text uses the word token.')).toBe(false)
  expect(looksSensitive('X-API-Key: ' + ref('NAME'))).toBe(false)
  expect(looksSensitive('api_key: ' + '<replace-me>')).toBe(false)
  expect(looksSensitive('token: ' + 'process.env.MCP_TOKEN')).toBe(false)
})

it.each([
  '{"normal":1, "mcpServers":{"old":{"url":"https://example.org/"}}}',
  '{"normal":1, "mcpServers":{ "old": { "url":"https://example.org/" }, }}',
  '\ufeff{\r\n\t"normal": 1, // note\r\n\t"mcpServers": { /* named */ "old": {"url":"https://example.org/"} // hint\r\n\t}\r\n}\r\n',
  '{\n  "normal": 1,\n  "mcpServers": {\n    "old": { "url": "https://example.org/" }\n  }\n}\n',
])('merges JSONC without touching existing servers, comments or newline style', text => {
  const servers = new Map([['new', { command: 'new' }], ['old', { command: 'old' }]])
  const out = mergeJson(text, servers)
  expect(out.added).toEqual(['new'])
  expect(out.conflicts).toBe(1)
  expect(parseSettings(out.data)).toEqual({ normal: 1, mcpServers: {
    old: { url: 'https://example.org/' }, new: { command: 'new' },
  } })
  if (text.startsWith('\ufeff')) {
    expect(out.data).toContain('\ufeff')
    expect(out.data).toContain('// note')
    expect(out.data).toContain('/* named */')
    expect(out.data).toContain('// hint')
    expect(out.data).not.toMatch(/(?<!\r)\n/)
  }
  expect(mergeJson(out.data, servers).data).toEqual(out.data)
})

it.each([
  '[mcp_servers."already.there"]\r\nurl = "https://example.org"\r\n',
  "mcp_servers.'already.there'.command = 'python'\r\n",
  "[mcp_servers]\r\n'already.there' = {command='binary'}\r\n",
  "[mcp_servers.'already.there'.env]\r\nV = 'value'\r\n",
])('detects TOML nested/dotted and literal table names without replacing existing content', original => {
  const text = 'description = """\r\n[mcp_servers.next]\r\n"""\r\n# [mcp_servers.next]\r\n' + original
  const servers = new Map([['already.there', { command: 'replace' }], ['next', { command: 'next' }]])
  const out = mergeToml(text, servers)
  expect(out.added).toEqual(['next'])
  expect(out.conflicts).toBe(1)
  expect(out.data.startsWith(text)).toBe(true)
  expect(out.data).not.toContain('replace')
  expect(out.data).not.toMatch(/(?<!\r)\n/)
  expect(mergeToml(out.data, servers).data).toBe(out.data)
})

it.each(['mcp_servers = {}', '[unclosed', 'x = ["a"', 'x = "bad', '[[mcp_servers]]', 'nonsense'])(
  'refuses an inline root or invalid TOML instead of corrupting it', input => {
    expect(() => mergeToml(input, new Map([['s', { command: 'ok' }]]))).toThrow()
  },
)

if (process.env.CODEX_BIN) it('loads the generated TOML in the isolated native Codex CLI', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: sample })
  materialize(planMcp(h, ['codex']))
  const output = execFileSync(process.env.CODEX_BIN!, ['mcp', 'list', '--json'], {
    cwd: h.project, env: isolatedEnvironment(h.home, h.codex), windowsHide: true, stdio: 'pipe',
    timeout: 15000, encoding: 'utf8',
  })
  const result = JSON.parse(output) as Array<{ name: string, enabled: boolean }>
  expect(result.map(entry => entry.name).sort()).toEqual(['remote.dev', 'shell'])
  expect(result.every(entry => entry.enabled === false)).toBe(true)
})

it('warns about unrelated credentials and never copies a command disguised as a shell invocation', () => {
  const h = fixture()
  const privateValue = ['sensitive', 'setting'].join('-')
  put(h.claudeJson, {
    primaryApiKey: privateValue,
    mcpServers: {
      normal: { command: 'node', args: ['script.js'] },
      hidden: { command: 'powershell -Command Write-Output' },
      chain: { command: 'tool && bad' },
      remote: { url: 'http://example.org/unencrypted' },
    },
  })
  const plan = planMcp(h, names)
  expect(plan.stats).toEqual({ mcp: 1, blocked: 3 })
  expect(plan.warnings.join(' ')).toContain('credentials in settings')
  expect(JSON.stringify(plan)).not.toContain(privateValue)
  expect(looksSensitive('Authorization: Bearer ' + ref('MCP_TOKEN'))).toBe(false)
})

it('detects credentials in escaped destination fields', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: sample })
  put(join(h.gemini, 'settings.json'), '{"pass\\u0077ord":"embedded"}')
  const out = planMcp(h, ['gemini'])
  expect(out.changes).toHaveLength(0)
  expect(JSON.stringify(out)).not.toContain('embedded')
})

it('skips unsafe source syntax and never remaps policies to tool approval grants', () => {
  const h = fixture()
  put(h.claudeJson, { mcpServers: sample })
  put(join(h.project, '.mcp.json'), '{"mcpServers": {"one":{}, "one":{}}}')
  put(join(h.claude, 'managed-settings.json'), {
    allowedMcpServers: [{ name: 'shell' }], mcpServers: { builtIn: { command: 'org-only' } },
  })
  const plan = planMcp(h, names)
  expect(plan.changes.length).toBe(3)
  expect(plan.changes.every(change => change.kind === 'mcp-review')).toBe(true)
  expect(JSON.stringify(plan)).not.toContain('org-only')
  expect(plan.warnings.join(' ')).toContain('ambiguous')
})
