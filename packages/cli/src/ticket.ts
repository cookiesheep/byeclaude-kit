import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { isObj } from '../../bridge/src/normalize.js'
import { listSnapshots, type Homes } from '../../core/src/index.js'
import { digest, directories, localPath, mkdir, publish, readRegular } from '../../core/src/snapshot-io.js'
import { trustedProgram } from '../../core/src/trusted-bin.js'
import { receiptText, receiptSvg, shareCopy, type ReceiptCounts } from './receipt.js'
import { receiptPng } from './receipt-png.js'
import { UsageError, type Flags } from './options.js'

const batchPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const fileName = 'breakup-receipt'
const platforms = new Map([['x', 'X'], ['xiaohongshu', '小红书'], ['小红书', '小红书'], ['v2ex', 'V2EX'], ['hn', 'HN']])

function count(row: unknown, key: string) {
  if (!isObj(row)) throw Error('Incomplete snapshot counts.')
  const value = row[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw Error('Invalid snapshot count.')
  return value
}

export function readTicket(homes: Homes, id?: string, shieldId?: string) {
  const snapshots = listSnapshots(homes.state).filter(s => s.status === 'committed')
  function pick(kind: string, target?: string) {
    const snapshot = snapshots.find(s => (!target || s.id === target) && isObj(s.metadata) && s.metadata.kind === kind)
    if (!snapshot || !isObj(snapshot.metadata)) throw new UsageError('No committed ' + kind + ' snapshot found. Check revert --list.')
    return snapshot.metadata
  }
  const migration = id || !shieldId ? pick('migration', id) : undefined
  const shield = shieldId ? pick('shield', shieldId) : undefined
  const get = (key: string) => migration ? count(migration.stats, key) : 0
  const counts: ReceiptCounts = {
    sessions: get('sessions'), skills: get('skills'), mcp: get('mcp'), memoryChars: get('memoryChars'),
    coveredLines: shield ? count(shield.stats, 'coveredLines') + count(shield.stats, 'addedLines') : 0,
  }
  const batch = migration?.reportBatchId
  return { counts, batch: typeof batch === 'string' && batchPattern.test(batch) ? batch : undefined }
}

function storeImages(dir: string, counts: ReceiptCounts, copy: Record<string, string>) {
  const base = localPath(resolve(dir))
  const text = Object.entries(copy).map(([name, message]) => '[' + name + ']\n' + message).join('\n\n') + '\n'
  const files = new Map<string, string | Uint8Array>([['.svg', receiptSvg(counts)], ['.png', receiptPng(counts)], ['.txt', text]])
  const names: string[] = []
  const pending: [string, string | Uint8Array][] = []
  for (const [extension, data] of files) {
    const name = fileName + extension
    const path = join(base, name)
    const existing = readRegular(path)
    if (!existing) pending.push([path, data])
    else if (existing.hash !== digest(data)) throw new UsageError('An export already exists. Choose another --out directory.')
    names.push(name)
  }
  directories(base, mkdir)
  for (const [path, data] of pending) publish(path, data, null)
  return names
}

export function clipboardCommands(project: string, platform = process.platform) {
  const commands: [string, string[]][] = []
  const keys = ['LANG','LC_ALL','LC_CTYPE']
  if (platform === 'win32') {
    keys.push('SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA')
    commands.push([join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())']])
  } else if (platform === 'darwin') {
    commands.push(['/usr/bin/pbcopy', []])
  } else {
    keys.push('DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','XAUTHORITY','HOME')
    for (const name of ['wl-copy', 'xclip']) {
      const bin = trustedProgram(project, dir => [join(dir, name)])
      if (bin) commands.push([bin, name === 'xclip' ? ['-selection', 'clipboard'] : []])
    }
  }
  const env: Record<string, string> = {}
  for (const key of keys) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return { commands, env }
}

function copyToClipboard(project: string, text: string) {
  const { commands, env } = clipboardCommands(project)
  const config = { input: text, env, timeout: 4000, windowsHide: true, stdio: 'pipe' } as const
  for (const [bin, args] of commands) {
    const proc = spawnSync(bin, args, config)
    if (proc.status === 0) return
  }
  throw new UsageError('Clipboard unavailable. Copy the local text instead.')
}

export function reportPreview(counts: ReceiptCounts, batch: string | undefined, origin: string | undefined) {
  if (!origin) throw new UsageError('Specify the receiving --observatory HTTPS origin.')
  let url: URL
  try { url = new URL(origin) } catch { throw new UsageError('Invalid observatory origin.') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
      url.username || url.password || url.hash || url.search || url.pathname !== '/') {
    throw new UsageError('Only a clean HTTPS origin or an HTTP loopback address is allowed.')
  }
  if (!batch || !batchPattern.test(batch) || !(counts.sessions || counts.skills)) {
    throw new UsageError('Nothing to report. Only migrated Codex sessions and skills are counted.')
  }
  if (counts.sessions > 10000 || counts.skills > 1000) {
    throw new UsageError('Batch exceeds the voluntary reporting limits. Local receipt export remains available.')
  }
  const endpoint = url.origin + '/v1/reports'
  const body = { version: 1, batch, sessions: counts.sessions, skills: counts.skills }
  const confirm = digest(endpoint + '\n' + JSON.stringify(body)).slice(0, 16)
  const notice = 'Voluntary self-report. The receiving server can see your network address. Only these counts and a random batch ID are sent.'
  return { endpoint, body, confirm, notice }
}

// A generic 2xx (including an HTML home page) cannot establish that a batch was counted.
async function acknowledge(response: Response) {
  const status = response.status
  const duplicate = status === 200
  const max = 1024
  const length = response.headers.get('content-length')
  const type = response.headers.get('content-type') ?? ''
  const invalid = new UsageError('Unconfirmed report. Receiver returned HTTP ' + status + '. Retry the same batch later.')
  if ((!duplicate && status !== 201) || !response.body ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(type) ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > max))) {
    void response.body?.cancel().catch(() => {})
    throw invalid
  }
  const reader = response.body.getReader()
  try {
    const bytes = new Uint8Array(max)
    let offset = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (offset + value.byteLength > max) throw invalid
      bytes.set(value, offset)
      offset += value.byteLength
    }
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset))
    const ack: unknown = JSON.parse(text)
    if (!isObj(ack) || Object.keys(ack).length !== 2 || ack.accepted !== true || ack.duplicate !== duplicate ||
        text.replace(/[ \r\n\t]/g, '') !== JSON.stringify(ack)) throw invalid
    return { sent: true, status, duplicate }
  } catch {
    void reader.cancel().catch(() => {})
    throw invalid
  } finally { reader.releaseLock() }
}

export async function makeTicket(homes: Homes, v: Flags) {
  const { counts, batch } = readTicket(homes, v.id, v['shield-id'])
  if (v['preview-report'] || v['confirm-report'] || v.observatory) {
    if (v.out || v.copy || !!v['preview-report'] === !!v['confirm-report'] || (v['confirm-report'] && v['dry-run'])) {
      throw new UsageError('Preview and confirm the report in separate commands without export or clipboard options.')
    }
    const preview = reportPreview(counts, batch, v.observatory)
    if (v['preview-report']) return { sent: false, ...preview }
    if (preview.confirm !== v['confirm-report']) throw new UsageError('Confirmation mismatch. Preview this batch and origin again.')
    const response = await fetch(preview.endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      credentials: 'omit', body: JSON.stringify(preview.body), signal: AbortSignal.timeout(10000),
    })
    return acknowledge(response)
  }
  const copy = shareCopy(counts)
  const platform = v.copy ? platforms.get(v.copy.toLowerCase()) : undefined
  if (v.copy && !platform) throw new UsageError('Use --copy x, xiaohongshu, v2ex or hn.')
  if (v['dry-run'] && (v.copy || v.out)) throw new UsageError('Remove --dry-run to export or copy a receipt.')
  const files = v.out ? storeImages(v.out, counts, copy) : []
  if (platform) copyToClipboard(homes.project, copy[platform]!)
  return { counts, text: receiptText(counts), files, copy, copied: platform, sent: false }
}
