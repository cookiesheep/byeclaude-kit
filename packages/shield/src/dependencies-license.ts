export type DependencySeverity = 'high' | 'review' | 'unknown' | 'low'
export type DependencyScope = 'runtime' | 'optional' | 'development' | 'unknown'
export interface LicenseRisk { severity: DependencySeverity, reason: string }
export interface ChannelFinding extends LicenseRisk { name: string, url: string }

export const licenseChannels: readonly ChannelFinding[] = [
  { name: 'Debian main', severity: 'high', url: 'https://www.debian.org/doc/debian-policy/ch-archive.html',
    reason: 'MITNC exclusions can conflict with DFSG requirements on recipients and fields of use. Consult the archive before distribution.' },
  { name: 'Fedora', severity: 'high', url: 'https://docs.fedoraproject.org/en-US/legal/license-approval/',
    reason: 'Verify allowed-license status for the relevant content type or request a Fedora Legal review before packaging MITNC software.' },
  { name: 'CRAN', severity: 'review', url: 'https://cran.r-project.org/web/packages/policies.html',
    reason: 'Confirm perpetual distribution rights, declare license changes and check package-specific restrictions with CRAN.' },
]

const severityOrder: Record<DependencySeverity, number> = { low: 0, unknown: 1, review: 2, high: 3 }
const unrestricted = new Set([
  'MIT', 'ISC', 'APACHE-2.0', 'APACHE-1.1', 'BSD-2-CLAUSE', 'BSD-3-CLAUSE', 'BSD-0-CLAUSE',
  '0BSD', 'ZLIB', 'UNLICENSE', 'CC0-1.0', 'BSL-1.0', 'BLUEOAK-1.0.0', 'PYTHON-2.0',
  'PSF-2.0', 'WTFPL', 'X11', 'MIT-0', 'UPL-1.0', 'UNICODE-3.0', 'UNICODE-DFS-2016',
])
const unknown: LicenseRisk = {
  severity: 'unknown', reason: 'Missing or unrecognized license. Inspect the distributed version and notices.',
}

function leaf(id: string): LicenseRisk {
  const code = id.toUpperCase()
  if (/^(?:A?GPL)(?:-?V?[123](?:\.0)?(?:-ONLY|-OR-LATER|\+)?)?$/.test(code)) {
    return { severity: 'high', reason: code.startsWith('A')
      ? 'AGPL. Check combined-work distribution and network source obligations for modified software.'
      : 'GPL. Check whether distribution creates one covered work with additional MITNC restrictions.' }
  }
  if (/^LGPL(?:-?V?[123](?:\.[01])?(?:-ONLY|-OR-LATER|\+)?)?$/.test(code)) {
    return { severity: 'review', reason: 'LGPL. Check modifications, linking, relinking and notice requirements.' }
  }
  if (/^(?:MPL-|EPL-|EUPL-|OSL-|CDDL-|CPL-|SSPL-|BUSL-|CC-BY-|ELASTIC-|POLYFORM-|UNLICENSED$|PROPRIETARY$)/.test(code)) {
    return { severity: 'review', reason: 'Check scope, distribution, licensing and notice requirements before bundling.' }
  }
  return unrestricted.has(code)
    ? { severity: 'low', reason: 'No strong copyleft indicator. Retain applicable licenses and notices.' }
    : unknown
}

function combine(a: LicenseRisk, b: LicenseRisk, op: 'AND' | 'OR'): LicenseRisk {
  const higher = severityOrder[a.severity] >= severityOrder[b.severity] ? a : b
  if (op === 'AND') return higher
  if (a.severity === 'low' && b.severity === 'low') return a
  if (a.severity === 'unknown' && b.severity === 'unknown') return unknown
  if (a.severity === 'high' && b.severity === 'high') {
    return { severity: 'high', reason: 'All offered branches indicate strong copyleft. Check coverage and distribution.' }
  }
  return { severity: 'review', reason: 'Alternative licenses. Confirm eligibility and record the chosen branch before distribution.' }
}

/** Bounded SPDX expression evaluation. WITH binds to an identifier, AND precedes OR.
 * Classifying a declaration is not a legal determination about a combined work. */
export function assessLicense(raw: string | null | undefined, scope: DependencyScope = 'runtime'): LicenseRisk {
  if (!raw || raw.length > 1024) return unknown
  const expression = raw.trim().replace(/^GNU (Affero |Lesser |Library )?General Public License\b.*$/i,
    (_, prefix: string | undefined) => prefix ? (/affero/i.test(prefix) ? 'AGPL' : 'LGPL') : 'GPL')
    .replace(/^MIT License$/i, 'MIT').replace(/^Apache(?: Software)? License(?:,? Version)? 2\.0$/i, 'Apache-2.0')
  const parts = expression.match(/[()]|[^\s()]+/g) ?? []
  let cursor = 0
  const keyword = () => parts[cursor]?.toUpperCase()
  const take = () => {
    const id = parts[cursor++]
    if (!id || !/^[a-z0-9][\w.-]*(?::LicenseRef-[\w.-]+)?\+?$/i.test(id) || /^(?:WITH|AND|OR)$/i.test(id)) {
      throw Error('Unexpected SPDX token')
    }
    return id
  }
  function item(depth: number): LicenseRisk {
    if (depth > 32) throw Error('Excessive SPDX nesting')
    if (keyword() === '(') {
      cursor++
      const result = choice(depth + 1)
      if (parts[cursor++] !== ')') throw Error('Unbalanced SPDX expression')
      return result
    }
    const base = leaf(take())
    if (keyword() !== 'WITH') return base
    cursor++
    take()
    return { severity: 'review', reason: 'Exception declared. Verify its text, applicability and residual licensing duties.' }
  }
  function all(depth: number) {
    let result = item(depth)
    while (keyword() === 'AND') { cursor++; result = combine(result, item(depth), 'AND') }
    return result
  }
  function choice(depth: number) {
    let result = all(depth)
    while (keyword() === 'OR') { cursor++; result = combine(result, all(depth), 'OR') }
    return result
  }
  let risk: LicenseRisk
  try {
    risk = choice(0)
    if (cursor !== parts.length) throw Error('Unparsed SPDX content')
  } catch {
    risk = /\b(?:A|L)?GPL|General Public License/i.test(expression)
      ? { severity: 'review', reason: 'Nonstandard declaration suggests copyleft. Check original license and any alternatives.' }
      : unknown
  }
  if (risk.severity === 'high' && scope === 'development') {
    return { severity: 'review', reason: 'Development dependency. Check whether code or generated output ships. ' + risk.reason }
  }
  if (risk.severity === 'high' && scope === 'optional') {
    return { severity: 'review', reason: 'Optional dependency. Check which release variants include it. ' + risk.reason }
  }
  return risk
}
