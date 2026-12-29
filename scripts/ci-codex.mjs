// The integration suite needs only the native executable, with no account or postinstall hooks.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, createReadStream, lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const version = '0.180.0'
// dist.integrity of the official @openai/codex platform releases on registry.npmjs.org.
const pins = {
  "linux-x64": "sha512-J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg==",
  "linux-arm64": "sha512-8biBqj5XLrjfB1PKB5/WlZjKUGhQ8koRBVi5CIRwg97ZXlcd039vizJ3gOfr/3z/0sUaI+9Rx8GVEtS+fsQ5sA==",
  "darwin-arm64": "sha512-19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==",
  "darwin-x64": "sha512-ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA==",
  "win32-x64": "sha512-d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==",
  "win32-arm64": "sha512-Xgm/yL/aXoyP3AGMPKCGf7n0MK6svAjEr9KZCjodbGnhESTLEpxgw13Qotc4swycbqmRVLOTMvArq/jrVOFbcw=="
}
const platform = process.platform + '-' + process.arch
const integrity = pins[platform]
if (!integrity) throw Error('Unsupported Codex test platform')
const system = { linux: 'unknown-linux-musl', win32: 'pc-windows-msvc', darwin: 'apple-darwin' }[process.platform]
const target = (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-' + system
const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
const path = 'package/vendor/' + target + '/bin/' + name
const ci = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_ENV && process.env.RUNNER_TEMP
const root = realpathSync(mkdtempSync(join(ci || tmpdir(), 'bc-native-')))
const binary = join(root, path)
let keep = false
try {
  let archive
  if (!ci && process.argv[2]) archive = resolve(process.argv[2])
  else {
    const npm = process.env.npm_execpath
    if (!npm) throw Error('Use npm run ci:codex')
    const spec = '@openai/codex@' + version + '-' + platform
    const raw = execFileSync(process.execPath, [npm,'pack',spec,'--ignore-scripts','--registry=https://registry.npmjs.org',
      '--json','--no-audit','--no-fund','--no-update-notifier'], { cwd: root, encoding:'utf8',timeout:300000,windowsHide:true })
    const [artifact] = JSON.parse(raw)
    if (!/^openai-codex-[a-z0-9.-]+\.tgz$/.test(artifact.filename)) throw Error('Unexpected npm archive name')
    archive = join(root,artifact.filename)
  }
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  if ('sha512-' + hash.digest('base64') !== integrity) throw Error('Unexpected Codex binary archive digest')
  execFileSync('tar', ['-xzf',archive,'-C',root,path], { cwd:root,windowsHide:true,timeout:120000 })
  if (!lstatSync(binary).isFile() || /[\r\n]/.test(binary)) throw Error('Codex binary missing')
  console.log('PASS verified @openai/codex ' + version + ' · ' + platform)
  if (ci) {
    appendFileSync(process.env.GITHUB_ENV, 'CODEX_BIN=' + binary + '\n')
    keep = true // The next steps share this temporary runner directory.
  } else {
    execFileSync(process.execPath, ['scripts/verify-codex.mjs'], {
      env:{ ...process.env, CODEX_BIN:binary }, stdio:'inherit', timeout:180000, windowsHide:true,
    })
  }
} finally {
  if (!keep) rmSync(root, { recursive:true,force:true,maxRetries:5,retryDelay:250 })
}
