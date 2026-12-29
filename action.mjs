import { appendFileSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

// Resolve our own NodeNext imports back to committed TypeScript on Node 24.
// No npm install, workspace module resolution, checkout scripts or build step.
const packages = new URL('./packages/', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(packages) && !specifier.startsWith('node:')) {
      if (!specifier.startsWith('.') || !specifier.endsWith('.js')) throw Error('Unexpected toolkit import')
      const target = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (!target.href.startsWith(packages)) throw Error('Unexpected toolkit path')
      return nextResolve(target.href, context)
    }
    return nextResolve(specifier, context)
  },
})
const { incrementalCheck, IncrementalError } = await import('./packages/shield/src/incremental.ts')
hooks.deregister()

const env = process.env
function inputs() {
  const root = env.GITHUB_WORKSPACE || process.cwd()
  const base = env.INPUT_BASE?.trim()
  const head = env.INPUT_HEAD?.trim()
  const strict = env.INPUT_STRICT?.trim().toLowerCase() || 'false'
  if (strict !== 'true' && strict !== 'false') throw new IncrementalError('strict must be true or false.')
  const common = { root, scope: env.INPUT_SCOPE?.trim() || '.', strict: strict === 'true' }
  if (base && head) return { ...common, base, head }
  const event = env.GITHUB_EVENT_NAME
  if (event !== 'pull_request' && event !== 'push') {
    if (!base) throw new IncrementalError('Supply base for events other than push or pull_request.')
    return { ...common, base, head: head || 'HEAD' }
  }
  let payload
  try { payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) }
  catch { throw new IncrementalError('Cannot read the GitHub event. Supply explicit base and head commits.') }
  const pr = event === 'pull_request'
  const from = base || (pr ? payload?.pull_request?.base?.sha : payload?.before)
  const to = head || (pr ? payload?.pull_request?.head?.sha : payload?.after)
  if (!pr && !head && (payload?.deleted === true || /^0{40}$/.test(to))) return null
  if (!from || !to || typeof from !== 'string' || typeof to !== 'string') {
    throw new IncrementalError('Missing event commits. Supply explicit base and head commits.')
  }
  return { ...common, base: from, head: to, mergeBase: pr && !base }
}

function escaped(value) {
  return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
    .replaceAll('::', '%3A%3A').replaceAll('#', '%23')
}

function publish(status, report) {
  const findings = report?.findings ?? []
  const outputs = {
    status,
    passed: status === 'passed' || status === 'skipped',
    'checked-files': report?.checkedFiles ?? 0,
    'missing-headers': report?.missingHeaders ?? 0,
    'dependency-changes': report?.dependencyChanges ?? 0,
    'dependency-risks': report?.dependencyRisks ?? 0,
    warnings: findings.filter(f => f.severity === 'warning').length,
    errors: status === 'error' ? 1 : findings.filter(f => f.severity === 'error').length,
  }
  const rows = Object.entries(outputs)
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, rows.map(([k, v]) => k + '=' + v + '\n').join(''))
  // Only fixed labels, booleans and counters go to Markdown or step outputs.
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY,
    '### ByeClaude Shield · ' + status + '\n\n| Measure | Result |\n| --- | ---: |\n' +
    rows.slice(2).map(([k, v]) => '| ' + k + ' | ' + v + ' |\n').join('') +
    '\nHeaders apply to new paths in scope. Dependency evidence covers committed metadata across the repository.\n')
  const sorted = [...findings].sort((a, b) => a.severity.localeCompare(b.severity))
  for (const f of sorted.slice(0, 50)) {
    const file = f.path === '.' ? '' : ' file=' + escaped(f.path).replaceAll(':', '%3A').replaceAll(',', '%2C')
    console.log('::' + f.severity + file + '::' + escaped(f.message))
  }
  if (findings.length > 50) console.log('Annotations limited to 50. Run the incremental check locally for all findings.')
  console.log('ByeClaude Shield • ' + rows.map(([k, v]) => k + '=' + v).join(' '))
  if (!outputs.passed) process.exitCode = 1
}

try {
  const options = inputs()
  if (options) {
    const report = incrementalCheck(options)
    publish(report.passed ? 'passed' : 'failed', report)
    if (!report.passed && options.strict) console.log('Strict mode also treats warnings as failures.')
  } else publish('skipped')
} catch (error) {
  process.exitCode = 1
  const message = error instanceof IncrementalError ? error.message : 'Audit failed. Check the Git checkout and runner files.'
  console.log('::error::' + escaped(message))
  try { publish('error') } catch { console.log('::error::Cannot write GitHub runner output files.') }
}
