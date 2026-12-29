// Exercise npm's real remote-tarball path with only a loopback server and a clean home.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'

const npm = process.env.npm_execpath
if (!npm) throw Error('Use npm run test:archive')
const expected = JSON.parse(readFileSync('packages/cli/package.json','utf8')).version
// CI exercises the checked-out commit. Local pre-commit validation can use the scanned index.
const git = (...args) => execFileSync('git',args,{ windowsHide:true, maxBuffer:8*1024*1024 })
const rev = process.argv.includes('--index') ? git('write-tree').toString().trim() : 'HEAD'
const archive = git('archive','--format=tar.gz','--prefix=byeclaude-kit-'+expected+'/',rev)
const resource = '/cookiesheep/byeclaude-kit/tar.gz/v'+expected
const scratch = realpathSync(mkdtempSync(join(tmpdir(),'bye-archive-')))
const home = join(scratch,'profile')
const project = join(scratch,'demo')
const server = createServer((req,res)=>{
  if (req.url !== resource || !['GET','HEAD'].includes(req.method)) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200,{ 'Content-Type':'application/x-gzip', 'Content-Length':archive.length })
  res.end(req.method==='HEAD' ? undefined : archive)
})
try {
  mkdirSync(home)
  mkdirSync(project)
  writeFileSync(join(project,'CLAUDE.md'),'Keep the local fixture offline.\n')
  const env = Object.fromEntries(['LANG','LC_ALL','SystemRoot','WINDIR','COMSPEC','PATHEXT','SystemDrive']
    .flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]))
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
  const origin = 'http://127.0.0.1:'+server.address().port
  Object.assign(env,{
    HOME:home, USERPROFILE:home, LOCALAPPDATA:home, APPDATA:home, NO_PROXY:'127.0.0.1',
    PATH:[dirname(process.execPath),...(process.env.PATH ?? '').split(delimiter)
      .filter(s=>s&&!/[\\/]node_modules[\\/]\.bin/i.test(s))].join(delimiter),
    TMP:scratch, TEMP:scratch, TMPDIR:scratch, npm_config_cache:join(home,'cache'),
    npm_config_userconfig:join(home,'empty'), npm_config_registry:origin+'/',
    npm_config_fund:'false', npm_config_audit:'false', npm_config_update_notifier:'false',
    npm_config_fetch_retries:'0', npm_config_fetch_timeout:'15000',
  })
  writeFileSync(env.npm_config_userconfig,'')
  async function run(...args) {
    const result=await promisify(execFile)(process.execPath,[
      npm,'exec','--yes','--ignore-scripts','--',origin+resource,...args,
    ],{ cwd:project, env, encoding:'utf8', windowsHide:true, timeout:75000 })
    return result.stdout.trim()
  }
  assert.equal(await run('--version'),expected)
  const preview=JSON.parse(await run('migrate','--assets-only','--dry-run','--json'))
  assert.equal(preview.dryRun,true)
  assert.ok(preview.changed>0)
  assert.equal(existsSync(join(project,'AGENTS.md')),false)
  assert.equal(existsSync(join(home,'.byeclaude-kit')),false)
  console.log('PASS npm exec archive · '+expected+' · clean install · no build hooks · read-only migration preview')
} finally {
  server.closeAllConnections()
  server.close()
  rmSync(scratch,{recursive:true,force:true,maxRetries:5})
}
