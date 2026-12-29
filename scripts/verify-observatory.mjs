// The same contract runs on the Pages proxy with SQLite and on Wrangler's real workerd/D1.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { listen } from './observatory.mjs'
import { LocalDatabase } from '../apps/api/dist/apps/api/local/database.js'

export function settings() {
  return { RATE_SECRET: randomBytes(32).toString('hex'),
    SITE_KEYS: JSON.stringify({ 'local-qa': randomBytes(32).toString('hex') }) }
}
const entry = resolve('packages/cli/dist/cli/src/main.js')
const exec = promisify(execFile)

export async function exercise(origin, vars, pages = false) {
  const base = origin + '/v1'
  const home = mkdtempSync(join(tmpdir(), 'bc-dashboard-'))
  const project = join(home, 'private-test-project')
  const skill = join(project, '.claude', 'skills', 'sample')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: sample\ndescription: Private test\n---\nSynthetic data only.\n')
  try {
    const cli = async (...args) => {
      const { stdout } = await exec(process.execPath, [entry,'--json','--home',home,'--project',project,...args],
        { encoding: 'utf8', windowsHide: true, timeout: 30000 })
      assert.ok(!stdout.includes('private-test-project'))
      return JSON.parse(stdout)
    }
    const check = async (path, status = 200, init) => {
      const reply = await fetch(base + path, { ...init, signal: AbortSignal.timeout(15000) })
      assert.equal(reply.status, status, path + ' HTTP ' + reply.status)
      return reply
    }
    const summary = async () => (await check('/summary')).json()
    const first = await summary()
    assert.equal(first.github.repositories, 0)
    assert.equal(first.reports.batches, 0)
    assert.equal(first.blocks.count, 0)
    if (pages) {
      for (const path of ['/', '/receipt', '/method', '/repo/Example/Public']) {
        const page = await fetch(origin + path)
        assert.equal(page.status, 200)
        assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/)
        assert.match(await page.text(), /\/ui\/main.js/)
      }
      for (const path of ['/ui/main.js','/ui/receipt.js','/theme.css','/mark.svg']) {
        assert.equal((await fetch(origin + path)).status, 200)
      }
      for (const path of ['/apps/api/schema.sql','/package.json','/.git/config','/ui/index.ts','/test']) {
        assert.equal((await fetch(origin + path)).status, 404)
      }
      console.log('PASS Pages routes, strict browser policy and allowlisted assets')
    }
    const done = await cli('migrate','--assets-only','--apply')
    assert.equal(done.stats.skills, 1)
    const report = ['receipt','--id',done.id,'--observatory',origin]
    const preview = await cli(...report,'--preview-report')
    assert.equal((await summary()).reports.batches, 0)
    assert.deepEqual(Object.keys(preview.body).sort(), ['batch','sessions','skills','version'])
    assert.deepEqual(await cli(...report,'--confirm-report',preview.confirm), { sent:true, status:201, duplicate:false })
    assert.deepEqual(await cli(...report,'--confirm-report',preview.confirm), { sent:true, status:200, duplicate:true })
    assert.deepEqual((await summary()).reports, { batches:1, sessions:0, skills:1 })
    await check('/reports', 400, { method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({...preview.body, extra:'forbidden'}) })
    await check('/reports', 415, { method:'POST',headers:{'content-type':'application/json','content-encoding':'gzip'},
      body:JSON.stringify(preview.body) })
    console.log('PASS CLI snapshot → preview → consent → HTTP → D1, replay and schema rejection')
    const body = JSON.stringify({siteId:'local-qa',nonce:randomUUID(),timestamp:Date.now(),count:1})
    const signature = createHmac('sha256',JSON.parse(vars.SITE_KEYS)['local-qa']).update(body).digest('hex')
    const block = { method:'POST',body,headers:{'content-type':'application/json','x-byeclaude-signature':signature} }
    await check('/blocks', 201, block)
    await check('/blocks', 409, block)
    const last = await summary()
    assert.equal(last.blocks.count, 1)
    assert.deepEqual(last.github,first.github)
    assert.deepEqual(last.reports,{ batches:1,sessions:0,skills:1 })
    assert.ok(!JSON.stringify(last).includes(preview.body.batch))
    console.log('PASS signed 403 counter, replay rejection and three independent totals')
    await check('/repo/Example/Public',404)
    await check('/repo/Example/Public',202,{method:'POST',headers:{origin}})
    const badge = await check('/badge/Example/Public.svg')
    assert.match(badge.headers.get('content-type'),/image\/svg\+xml/)
    assert.ok(!(await badge.text()).includes('verified'))
    assert.equal((await summary()).github.repositories, 0)
    await check('/repo/Example/Public',403,{method:'POST',headers:{origin:'https://example.org'}})
    console.log('PASS neutral badge, verification queue and cross-origin rejection')
  } finally { rmSync(home,{recursive:true,force:true,maxRetries:5}) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const DB = new LocalDatabase()
  const vars = settings()
  const { origin, close } = await listen({ DB, ...vars })
  try { await exercise(origin, vars, true) }
  finally { await close(); DB.close() }
}
