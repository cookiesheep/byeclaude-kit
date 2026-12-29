import { execFileSync } from 'node:child_process'
import { TextDecoder } from 'node:util'

// Do not trust working-tree files, attributes, textconv, or Git replacement objects.
const git = (args, input) => execFileSync('git', ['--no-replace-objects', ...args], {
  input, maxBuffer: 128 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
})
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const records = args => utf8.decode(git(args)).split('\0').filter(Boolean)
const privateNames = [
  /(^|\/)(?:\.env[^/]*|\.dev\.vars[^/]*|\.npmrc|\.netrc|\.auth(?:\.json)?|auth\.json|id_(?:rsa|ed25519)[^/]*|jsonl_bridge\.py|开发进度与自检账本\.md)(?:\/|$)/i,
  /(^|\/)(?:\.ssh|\.omx|\.cache|\.codex|\.claude|\.wrangler|\.byeclaude[^/]*|\.private|__pycache__|node_modules|coverage|test-results|playwright-report|\.?te?mp|tmp|scratch|output|dist)(?:\/|$)/i,
  /(?:\.pem|\.pfx|\.p12|\.key|\.crt|\.jks|\.kdbx|\.sqlite[^/]*|\.db[^/]*|\.jsonl|\.log|\.tgz|\.zip|\.tar|\.gz|\.bak|\.tmp|\.tsbuildinfo)$/i,
  /credentials|secret[^/]*\.json$|\.(?:secrets|local)\.|^docs\/[^/]*2026-12-29\.md$/i,
]
const sensitive = [
  /(?:gh[pousr]_[a-z0-9]{30,}|github_pat_[a-z0-9_]{40,}|npm_[a-z0-9]{30,}|sk-(?:ant-|proj-)?[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{16,})/i,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\b(?:https?|ssh):\/\/[^/@\s]+:[^/@\s]+@/i,
  /\bbearer[ \t]+[a-z0-9._~+/=-]{16,}/i,
  /\b(?:github_token|gh_token|api[_-]?key|access[_-]?token|private[_-]?key|client[_-]?secret|password|_authToken)["']?\s*[:=]\s*["']?(?!process\.env\.|import\.meta\.env\.|secrets\.|env\.)[a-z0-9_+./=-]{8,}/i,
  /(?:[a-z]:[\\/]+users[\\/]+|\/(?:users|home)\/)[\p{L}\p{N}_.-]+[\\/]/iu,
]

function scan() {
  const all = process.argv.includes('--all')
  const changed = all ? null : new Set(records([
    'diff', '--cached', '--no-renames', '--no-ext-diff', '--name-only', '--diff-filter=ACMRTUXB', '-z',
  ]))
  const entries = []
  for (const record of records(['ls-files', '--stage', '-z'])) {
    const match = /^(\d+) ([a-f0-9]{40,64}) ([0-3])\t(.+)$/s.exec(record)
    if (!match) throw Error()
    const [, mode, oid, stage, path] = match
    if (changed && !changed.has(path)) continue
    if (stage !== '0') throw Error()
    changed?.delete(path)
    const normalized = path.normalize('NFKC').replaceAll('\\', '/')
    if (!['100644', '100755'].includes(mode)) return 'link or non-regular file'
    if (privateNames.some(rule => rule.test(normalized)) || sensitive.some(rule => rule.test(normalized))) {
      return 'protected filename'
    }
    entries.push(oid)
  }
  if (changed?.size) throw Error()
  if (entries.length) {
    // The batch protocol uses byte lengths. No file names or blob data are logged.
    const data = git(['cat-file', '--batch'], entries.join('\n') + '\n')
    let offset = 0
    for (const oid of entries) {
      const end = data.indexOf(10, offset)
      if (end < 0) throw Error()
      const [hash, type, length] = data.toString('ascii', offset, end).split(' ')
      const size = Number(length)
      if (hash !== oid || type !== 'blob' || !Number.isSafeInteger(size) || size < 0) throw Error()
      offset = end + 1
      if (data[offset + size] !== 10) throw Error()
      let text
      try { text = utf8.decode(data.subarray(offset, offset + size)) }
      catch { return 'non-UTF-8 blob' }
      if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return 'binary data'
      if (sensitive.some(rule => rule.test(text))) return 'possible credential or private user path'
      offset += size + 1
    }
    if (offset !== data.length) throw Error()
  }
  console.log('Safety scan passed for ' + entries.length + ' indexed files.')
}

try {
  const reason = scan()
  if (reason) {
    console.error('Safety scan blocked this commit (' + reason + '). Review the Git index locally.')
    process.exitCode = 1
  }
} catch {
  console.error('Cannot inspect the complete Git index. Commit blocked.')
  process.exitCode = 1
}
