import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isObj, type Obj } from '../../bridge/src/normalize.js'
import { digest, parseRecords } from '../../bridge/src/native.js'

export interface Readback {
  id: string
  path: string
  cwd: string
  expected: number
  hash: string
  relativePath: string
}

export function resolveCodexBinary(explicit = process.env.CODEX_BIN): string {
  if (explicit) {
    if (!isAbsolute(explicit) || !statSync(explicit).isFile() ||
       (process.platform === 'win32' && !explicit.toLowerCase().endsWith('.exe'))) {
      throw Error('Choose an absolute path to a Codex executable')
    }
    return realpathSync(explicit)
  }
  const win = process.platform === 'win32'
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const vendor = arch + '-pc-windows-msvc'
  const pkg = 'codex-win32-' + process.arch
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory) || resolve(directory) === process.cwd()) continue
    const paths = [join(directory, win ? 'codex.exe' : 'codex')]
    if (win) {
      const npm = join(directory, 'node_modules', '@openai')
      for (const root of [join(npm, 'codex', 'node_modules', '@openai', pkg), join(npm, pkg), join(npm, 'codex')]) {
        for (const dir of ['bin', 'codex']) paths.push(join(root, 'vendor', vendor, dir, 'codex.exe'))
      }
    }
    for (const candidate of paths) {
      if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return realpathSync(candidate)
    }
  }
  throw Error('Install Codex CLI or select its native binary with --codex-bin')
}

export function isolatedEnvironment(root: string, codexDir: string, sqliteDir = codexDir): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'SystemDrive', 'LANG', 'LC_ALL']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const proxy = 'http://127.0.0.1:1'
  return { ...env, HOME: root, USERPROFILE: root, CODEX_HOME: codexDir, CODEX_SQLITE_HOME: sqliteDir,
    TMP: root, TEMP: root, TMPDIR: root, XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'), XDG_CACHE_HOME: join(root, 'cache'),
    APPDATA: join(root, 'Roaming'), LOCALAPPDATA: join(root, 'Local'),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: 'localhost,127.0.0.1',
    http_proxy: proxy, https_proxy: proxy, no_proxy: 'localhost,127.0.0.1',
    DO_NOT_TRACK: '1', OTEL_SDK_DISABLED: 'true',
  }
}

export function codexVersion(binary: string) {
  const root = mkdtempSync(join(tmpdir(), 'bye-version-'))
  try {
    const version = execFileSync(binary, ['--version'], {
      env: isolatedEnvironment(root, root), cwd: root, windowsHide: true, timeout: 12000,
      stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
    }).match(/codex(?:-cli)?\s+(\d+\.\d+\.\d+[-.\w]*)/i)?.[1]
    if (!version) throw Error('Unrecognized Codex CLI version')
    return version
  } finally { rmSync(root, { force: true, recursive: true, maxRetries: 5 }) }
}

class RpcFailure extends Error {
  constructor(public code: number, method: string) { super('Codex rejected ' + method + ' (' + code + ')') }
}

type Pending = { resolve: (result: Obj) => void, reject: (err: Error) => void, method: string }
export class CodexClient {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<number, Pending>()
  private seq = 0
  private stopped: Promise<void>
  constructor(binary: string, root: string, codex: string, sqlite = codex) {
    this.child = spawn(binary, ['app-server', '-c', 'analytics.enabled=false', '-c',
      'check_for_update_on_startup=false', '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"'], {
      cwd: root, env: isolatedEnvironment(root, codex, sqlite), stdio: 'pipe', windowsHide: true,
    })
    this.child.stderr.resume()
    this.child.stdin.on('error', () => this.fail())
    const stream = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    stream.on('line', line => {
      let obj: unknown
      try { obj = JSON.parse(line) } catch { return }
      if (!isObj(obj)) return
      if (typeof obj.method === 'string') {
        // No model turns, interactive login, tool execution or approvals during verification.
        if (obj.id !== undefined) this.send({ id: obj.id, error: { code: -32601, message: 'Readback only' } })
        return
      }
      if (typeof obj.id !== 'number') return
      const req = this.pending.get(obj.id)
      if (!req) return
      if (isObj(obj.error)) req.reject(new RpcFailure(Number(obj.error.code), req.method))
      else req.resolve(isObj(obj.result) ? obj.result : {})
    })
    this.stopped = new Promise(done => {
      this.child.once('error', () => this.fail())
      this.child.once('close', () => { this.fail(); stream.close(); done() })
    })
  }
  private fail() { for (const req of this.pending.values()) req.reject(Error('Codex app-server closed')) }
  private send(data: Obj) { this.child.stdin.write(JSON.stringify(data) + '\n') }
  async request(method: string, params: Obj) {
    const id = ++this.seq
    if (this.child.exitCode !== null || !this.child.stdin.writable) throw Error('Codex app-server unavailable')
    let timer: NodeJS.Timeout | undefined
    try {
      return await new Promise<Obj>((resolve, reject) => {
        timer = setTimeout(() => reject(Error('Timed out reading Codex ' + method)), 30000)
        this.pending.set(id, { resolve, reject, method })
        this.send({ id, method, params })
      })
    } finally { clearTimeout(timer); this.pending.delete(id) }
  }
  async init() {
    const hello = await this.request('initialize', {
      clientInfo: { name: 'byeclaude_kit', version: '0.1.0' }, capabilities: { experimentalApi: true },
    })
    this.send({ method: 'initialized', params: {} })
    return hello
  }
  async close() {
    this.child.stdin.end()
    const kill = setTimeout(() => this.child.kill(), 4000)
    try { await this.stopped } finally { clearTimeout(kill) }
  }
  async resume(id: string, cwd: string) {
    const result = await this.request('thread/resume', { threadId: id, cwd })
    if (!isObj(result.thread) || result.thread.id !== id) throw Error('Codex did not resume the expected thread')
    const turns: Obj[] = []
    let cursor: string | undefined
    const seen = new Set<string>()
    try {
      do {
        const page = await this.request('thread/turns/list', { threadId: id, cursor, itemsView: 'full', limit: 100 })
        if (Array.isArray(page.data)) for (const turn of page.data) if (isObj(turn)) turns.push(turn)
        cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
        if (cursor && seen.has(cursor)) throw Error('Codex repeated a pagination cursor')
        if (cursor) seen.add(cursor)
      } while (cursor)
    } catch (err) {
      if (!(err instanceof RpcFailure) || err.code !== -32601) throw err
    }
    if (!turns.length && Array.isArray(result.thread.turns)) return result.thread.turns.filter(isObj)
    return turns
  }
}

export function verifyVisible(body: string, turns: Obj[], expected: number) {
  if (!expected || turns.length !== expected) throw Error('Incomplete Codex readback. Expected ' + expected + ' turns, got ' + turns.length)
  const messages = new Map<string, number>()
  const count = (role: string, text: string, amount: number) => {
    const key = digest(role + '\n' + text.trim().replaceAll('\r\n', '\n'))
    messages.set(key, (messages.get(key) || 0) + amount)
  }
  for (const row of parseRecords(body).rows) {
    if (row.type !== 'event_msg' || !isObj(row.payload)) continue
    const p = row.payload
    if (p.type === 'user_message') count('user', String(p.message), 1)
    if (p.type === 'agent_message') count('assistant', String(p.message), 1)
  }
  for (const turn of turns) {
    if (!Array.isArray(turn.items) || !turn.items.length) throw Error('Codex recovered an empty turn')
    for (const item of turn.items.filter(isObj)) {
      if (item.type === 'agentMessage') count('assistant', String(item.text), -1)
      if (item.type === 'userMessage' && Array.isArray(item.content)) {
        count('user', item.content.filter(isObj).filter(part => part.type === 'text').map(part => part.text).join('\n'), -1)
      }
    }
  }
  if (!messages.size || [...messages.values()].some(n => n !== 0)) throw Error('Incomplete Codex message readback')
}

export async function usingClient<T>(client: CodexClient, run: (client: CodexClient) => Promise<T>) {
  try { await client.init(); return await run(client) } finally { await client.close() }
}

/** Resume may append settings to the file. Verify exact post-write bytes under an empty,
 * isolated CODEX_HOME with no project config, credentials, plugins or MCP servers. */
export async function verifyNativeCopies<T>(binary: string, files: Readback[], register: (blankHome: string) => Promise<T>) {
  const temp = mkdtempSync(join(tmpdir(), 'bye-verify-'))
  const home = join(temp, '.codex')
  const blank = join(temp, 'empty')
  const work = join(temp, 'project')
  try {
    for (const dir of [home, blank, work]) mkdirSync(dir, { mode: 0o700 })
    // Let this exact native client initialize its own schema, even on first use.
    await usingClient(new CodexClient(binary, temp, blank), async client => {
      await client.request('thread/list', { limit: 1 })
    })
    for (const item of files) {
      const target = resolve(home, item.relativePath)
      if (!/^sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[\dT-]+[a-f0-9-]+\.jsonl$/i.test(item.relativePath) || existsSync(target)) {
        throw Error('Unexpected rollout filename')
      }
      const bytes = readFileSync(item.path)
      if (digest(bytes) !== item.hash) throw Error('Rollout changed before validation')
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 })
    }
    await usingClient(new CodexClient(binary, temp, home), async client => {
      await client.request('thread/list', { limit: 1 })
      for (const item of files) {
        const turns = await client.resume(item.id, work)
        verifyVisible(readFileSync(item.path, 'utf8'), turns, item.expected)
      }
    })
    return await register(blank)
  } finally {
    if (process.platform !== 'win32') chmodSync(temp, 0o700)
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
