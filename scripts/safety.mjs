const privateNames = [
  /(^|\/)(?:\.env[^/]*|\.dev\.vars[^/]*|\.npmrc|\.netrc|\.auth(?:\.json)?|auth\.json|id_(?:rsa|ed25519)[^/]*|jsonl_bridge\.py|开发进度与自检账本\.md)(?:\/|$)/i,
  /(^|\/)(?:\.ssh|\.omx|\.cache|\.codex|\.claude|\.wrangler|\.byeclaude[^/]*|\.private|__pycache__|node_modules|coverage|test-results|playwright-report|\.?te?mp|tmp|scratch|output|dist)(?:\/|$)/i,
  /(?:\.pem|\.pfx|\.p12|\.key|\.crt|\.jks|\.kdbx|\.sqlite[^/]*|\.db[^/]*|\.jsonl|\.log|\.tgz|\.zip|\.tar|\.gz|\.bak|\.tmp|\.tsbuildinfo)$/i,
  /credentials|secret[^/]*\.json$|\.(?:secrets|local)\.|^docs\/[^/]*2026-12-29\.md$/i,
]
const sensitive = [
  // Site secrets also appear in Wrangler variables or JSON embedded in a string.
  /\b(?:RATE_SECRET|BYECLAUDE_SITE_SECRET|SITE_KEYS)["']?\s*[:=]\s*(?!process\.env\.|import\.meta\.env\.|secrets\.|env\.)(?:["'\x60][^"'\x60$\r\n]{16,}|[a-z0-9+_./=-]{20,})/i,
  /\bSITE_KEYS["']?\s*[:=]\s*(?:JSON\.stringify\(\s*)?["'\x60]?\{[^}]{0,4096}?:\s*\\?["'\x60][^"'\x60$\r\n]{16,}/i,
  /(?:gh[pousr]_[a-z0-9]{30,}|github_pat_[a-z0-9_]{40,}|npm_[a-z0-9]{30,}|sk-(?:ant-|proj-)?[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{16,})/i,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\b(?:https?|ssh):\/\/[^/@\s]+:[^/@\s]+@/i,
  /\bbearer[ \t]+[a-z0-9._~+/=-]{16,}/i,
  /\b(?:github_token|gh_token|api[_-]?key|access[_-]?token|private[_-]?key|client[_-]?secret|password|_authToken)["']?\s*[:=]\s*["']?(?!process\.env\.|import\.meta\.env\.|secrets\.|env\.)[a-z0-9_+./=-]{8,}/i,
  /(?:[a-z]:[\\/]+users[\\/]+|\/(?:users|home)\/)[\p{L}\p{N}_.-]+[\\/]/iu,
]

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function protectedName(path) {
  const normalized = path.normalize('NFKC').replaceAll('\\', '/')
  return privateNames.some(rule => rule.test(normalized)) || sensitive.some(rule => rule.test(normalized))
}

export function unsafeContent(buffer) {
  let text
  try { text = utf8.decode(buffer) }
  catch { return 'non-UTF-8 blob' }
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return 'binary data'
  if (sensitive.some(rule => rule.test(text))) return 'possible credential or private user path'
}
