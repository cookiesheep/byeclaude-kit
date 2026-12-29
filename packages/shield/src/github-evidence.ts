export function isRepositoryName(value: string): boolean {
  if (typeof value !== 'string' || value.length > 140) return false
  return /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i.test(value)
}

const ignored = /^(?:__?(?:tests?|fixtures?|mocks?)__?|test[-_]?data|demos?|tutorials?|mocks?|doc(?:s|umentation)?(?:[-_]src)?|dist|build|archives?|samples?|examples?|fixtures?|specs?|tests?|templates?|(?:third[-_ ]?party)|vendor(?:ed|s)?|node_modules|deps|external|generated|copies|notices?|licenses?|legal|(?:old[-_])?versions?)$/i
const standard = /^(?:LICENSE|LICENCE)(?:\.(?:txt|md))?$/i
export const named = 'LICENSES/LicenseRef-MITNC-1.1.txt'

export function isLicensePath(path: string) {
  if (!path || path.length > 512 || path.includes('\\')) return false
  const parts = path.split('/')
  if (parts.slice(-2).join('/') === named) parts.splice(-2)
  else if (!standard.test(parts.pop() ?? '')) return false
  return parts.length <= 10 && parts.every(p => /^[\p{L}\p{M}\p{N}@_-][\p{L}\p{M}\p{N} +@._-]{0,99}$/u.test(p)
    && !/[ .]$/.test(p) && !ignored.test(p))
}

// The marker contains only a project-relative public license path. A verifier
// must still fetch the actual body at the same default-branch commit.
export function scopeHint(scope: string) {
  const path = scope + '/LICENSE'
  if (!isLicensePath(path)) throw Error('This scope cannot be linked to a public verification badge.')
  return '<!-- byeclaude-kit-license: ' + encodeURIComponent(path).replaceAll('-', '%2D') + ' -->'
}

export function readScopeHint(readme: string) {
  const match = /^<!-- byeclaude-kit-license: ([a-z0-9_.%~-]{1,6144}) -->\r?$/im.exec(readme)
  if (!match) return
  try {
    const path = decodeURIComponent(match[1]!)
    if (path.endsWith('/LICENSE') && isLicensePath(path)) return path
  } catch { /* A malformed hint is never evidence. */ }
  return undefined
}
