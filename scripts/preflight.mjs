// No registry calls, publish step, install hooks, user home or global prefix changes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { aliases, assertPaths, auditDirectory, checkContent } from './package-contents.mjs'

const npm = process.env.npm_execpath
if (!npm) throw Error('Run npm run preflight at the repository root.')
const cli = resolve('packages/cli')
const { expected, pkg } = auditDirectory(cli)
const { readTar } = await import('../packages/cli/dist/shield/src/artifact.js')
const windows = process.platform === 'win32'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'bye-pack-')))
const profile = join(scratch, 'profile')
const project = join(scratch, 'project')
const env = Object.fromEntries(['LANG','LC_ALL','SystemRoot','WINDIR','COMSPEC','PATHEXT','SystemDrive']
  .flatMap(k => process.env[k] ? [[k, process.env[k]]] : []))
const path = [dirname(process.execPath), ...(process.env.PATH ?? '').split(delimiter)
  .filter(s => s && !/[\\/]node_modules[\\/]\.bin/i.test(s))].join(delimiter)
Object.assign(env, {
  PATH: path, HOME: profile, USERPROFILE: profile, TEMP: scratch, TMP: scratch, TMPDIR: scratch,
  LOCALAPPDATA: profile, APPDATA: profile, XDG_CACHE_HOME: join(profile,'.cache'),
  npm_config_cache: join(scratch, 'cache'), npm_config_userconfig: join(scratch, 'empty-config'),
  npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_ignore_scripts: 'true',
  npm_config_audit: 'false', npm_config_fund: 'false',
})

function run(bin, args, cwd, options = {}) {
  try {
    return execFileSync(bin, args, { cwd, env, timeout: 90000, windowsHide: true,
      encoding: 'utf8', stdio: 'pipe', maxBuffer: 4 * 1024 * 1024, ...options })
  } catch (err) {
    const detail = /(?:npm (?:error|ERR!) code )([A-Z0-9_]+)/i.exec(String(err.stderr))?.[1]
    throw Error('Isolated ' + args.slice(bin === process.execPath ? 1 : 0, 4).join(' ').split(' ')[0] +
      ' command failed. ' + (detail ?? err.code ?? err.status ?? 'See local installation settings.'))
  }
}
function pack(dryRun) {
  const [report] = JSON.parse(run(process.execPath, [npm, 'pack','--json','--ignore-scripts','--offline',
    '--workspaces=false','--pack-destination',scratch,...(dryRun ? ['--dry-run'] : [])],cli))
  assert.equal(report.name,pkg.name)
  assert.equal(report.version,pkg.version)
  assert.equal(report.filename, pkg.name + '-' + pkg.version + '.tgz')
  assertPaths(report.files.map(entry => entry.path), expected)
  assert.equal(report.entryCount,expected.length)
  console.log('PASS npm pack' + (dryRun ? ' --dry-run' : '') + ' · ' + report.id + ' · ' +
    report.entryCount + ' files · ' + report.size + ' compressed / ' + report.unpackedSize + ' unpacked bytes')
  return report
}

function install(prefixName, input) {
  const prefix = join(scratch,prefixName)
  const binDir = windows ? prefix : join(prefix,'bin')
  const module = join(windows ? prefix : join(prefix,'lib'), 'node_modules', pkg.name)
  run(process.execPath, [npm,'install','--global','--ignore-scripts','--install-links','--offline',
    '--prefix',prefix,'--no-audit','--no-fund',input], scratch)
  assert.equal(lstatSync(module).isDirectory(),true)
  for (const file of expected) {
    if (!readFileSync(join(module,file)).equals(readFileSync(join(cli,file)))) throw Error('Installed module differs from source package.')
  }
  function invoke(name, ...args) {
    const binary = join(binDir, name + (windows ? '.cmd' : ''))
    assert.ok(existsSync(binary))
    // Fixed argv only. No user-supplied paths or shell interpolation.
    if (windows) return run(join(env.SystemRoot, 'System32','cmd.exe'), ['/d','/c', name + '.cmd', ...args],
      project, { env: { ...env, PATH: binDir + delimiter + path } })
    return run(binary, args, project)
  }
  for (const alias of aliases) {
    assert.equal(invoke(alias,'--version').trim(), pkg.version)
    assert.match(invoke(alias,'--help'), /migrate\s+--to codex/)
  }
  const preview = JSON.parse(invoke(aliases[0],'migrate','--assets-only','--dry-run','--json'))
  assert.equal(preview.dryRun, true)
  assert.ok(preview.changed > 0)
  const rules = join(project, 'AGENTS.md')
  assert.equal(existsSync(rules), false)
  if (prefixName === 'tarball') {
    const applied = JSON.parse(invoke(aliases[1],'migrate','--assets-only','--apply','--json'))
    assert.ok(applied.id && existsSync(rules))
    assert.equal(JSON.parse(invoke(aliases[0],'receipt','--json')).sent,false)
    assert.equal(JSON.parse(invoke(aliases[0],'revert','--apply','--json')).id, applied.id)
    assert.equal(existsSync(rules), false)
  }
  console.log('PASS global ' + prefixName + ' install · both aliases · ' +
    (prefixName === 'tarball' ? 'preview, apply, receipt, rollback' : 'preview'))
}

try {
  mkdirSync(profile)
  mkdirSync(project)
  writeFileSync(join(project, 'CLAUDE.md'), 'Run the fixture checks.\n')
  writeFileSync(env.npm_config_userconfig, '')
  const preview = pack(true)
  assert.equal(existsSync(join(scratch,preview.filename)),false)
  const packed = pack(false)
  const archive = join(scratch,packed.filename)
  const tail = readFileSync(archive)
  assert.equal(tail.length,packed.size)
  assert.equal('sha512-' + createHash('sha512').update(tail).digest('base64'), packed.integrity)
  const contents = readTar(tail)
  assertPaths(contents.keys(), expected.map(path => 'package/' + path))
  for (const [name,data] of contents) {
    const file = name.slice('package/'.length)
    checkContent(file,data)
    if (!data.equals(readFileSync(join(cli,file)))) throw Error('Unexpected bytes in package')
  }
  console.log('PASS exact tar entries, content scan and SHA-512 integrity · ' + packed.integrity)
  install('tarball',archive)
  install('directory',cli)
  // npm can treat an absolute positional filename as an executable and open an
  // archive viewer on Windows. Resolve the named package from a clean local tree.
  writeFileSync(join(project,'package.json'), JSON.stringify({ name:'bc-sample',private:true }))
  run(process.execPath,[npm,'install','--offline','--no-save','--ignore-scripts','--no-package-lock',archive],project)
  for (const spec of [pkg.name, pkg.name + '@' + pkg.version]) {
    const inferred = run(process.execPath,[npm,'exec','--offline','--yes','--ignore-scripts','--',spec,'--version'],project)
    assert.equal(inferred.trim(),pkg.version)
  }
  console.log('PASS offline npm exec · local package name and exact version')
  if (process.argv.includes('--save')) {
    const output = resolve('output/release')
    mkdirSync(output,{ recursive:true })
    const file = join(output, packed.filename)
    if (existsSync(file)) {
      if (!readFileSync(file).equals(tail)) throw Error('A different release candidate already exists. Move it aside first.')
    } else writeFileSync(file,tail,{ flag:'wx', mode:0o600 })
    console.log('Saved verified tarball to output/release/' + packed.filename)
  }
} finally {
  rmSync(scratch,{ recursive:true, force:true, maxRetries:5, retryDelay:250 })
}
