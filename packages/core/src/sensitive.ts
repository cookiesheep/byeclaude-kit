/** Pure offline screening. Never include the matching string in a diagnostic. */
const signatures = [
  /(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{30,}|npm_[a-z0-9]{20,}|xox[baprs]-[a-z0-9-]{12,})/i,
  /\b(?:sk-(?:ant-|proj-|or-v1-)?[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|sk_(?:live|test)_[a-z0-9]{10,}|glpat-[\w-]{16,})/i,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/,
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\b[a-z][\w+.-]{1,20}:\/\/[^/\s@:]+:[^/\s@]+@/i,
  /\b(?:Bearer|Basic)[ \t]+[\w+/=.-]{8,}/i,
]

export function isSensitiveName(name: string): boolean {
  const key = name.replace(/[-_. ]/g, '').toLowerCase()
  return /(?:apikey|apikeys|token|authkey|password|passwd|passphrase|authtoken|privatekey|accesskey(?:id)?|secret|secretkey|authorization|credential|cookie|sessionid|signature|subscriptionkey|authorizationheader|authheader|apikeyheader|accesstoken|secretaccesskey|clientsecret|securitycode|clientpassword|sastoken)$/.test(key)
    || /^(?:pwd|auth|apikey|clientkey|xauth|xkey|sig|key|xaccess|xapi|xauthorization)$/.test(key)
}

export function variableName(value: string): string | undefined {
  const match = /^(?:\$\{(?:env:)?([a-z_]\w*)\}|\$([a-z_]\w*)|%([a-z_]\w*)%)$/i.exec(value.trim())
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

function reference(value: string) {
  const stripped = value.trim().replace(/^(?:Bearer|Basic)\s+/i, '')
  return variableName(stripped) !== undefined
    || /^(?:(?:process|import\.meta)\.env|env|secrets)\.[a-z_]\w*$/i.test(stripped)
    || /^<[\w .-]{1,80}>$|^\*{3,}$|^\[redacted\]$/i.test(stripped)
    || /^\$\{\{\s*(?:secrets|env)\.[a-z_]\w*\s*\}\}$/i.test(stripped)
}

export function looksSensitive(value: string | Uint8Array): boolean {
  const text = typeof value === 'string' ? value : Buffer.from(value).toString(
    value[0] === 255 && value[1] === 254 ? 'utf16le' : 'utf8',
  )
  if (signatures.some(re => re.test(text))) return true
  // Assignments, JSON/TOML fields, CLI flags and URL parameters. Exclude environment references.
  const pairs = /(?:^|[\s"'\x60,;{?&])(-{0,2}[\w.-]{1,100})["'\x60]?[ \t]*(?:[:=][ \t]*|(?<=--[\w.-]{1,100})[ \t]+)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|\x60([^\x60\r\n]*)\x60|(\$\{\{[^}\r\n]*\}\}|[^\s"'&,;\x60]+))/gm
  for (const match of text.matchAll(pairs)) {
    const key = match[1]!
    let candidate = match[2] ?? match[3] ?? match[4] ?? match[5]
    if (match[5] && /^(?:basic|bearer)$/i.test(match[5])) {
      const after = text.slice(match.index + match[0].length, match.index + match[0].length + 300)
      candidate = after.match(/^[ \t]+([^\s"',;\x60]+)/)?.[1] ?? candidate
    }
    if (candidate && isSensitiveName(key) && !reference(candidate)) return true
  }
  return false
}
