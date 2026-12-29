// Run through the pinned, optional Wrangler CLI. No deployment, login, remote D1 or production secrets.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { exercise, settings } from './verify-observatory.mjs'

process.env.WRANGLER_SEND_METRICS = 'false'
process.env.WRANGLER_HIDE_BANNER = 'true'
const require = createRequire(import.meta.url)
const path = process.env.PATH.split(delimiter).find(p => /[\\/]_npx[\\/][a-f0-9]+[\\/]node_modules[\\/]\.bin$/i.test(p)
  && existsSync(resolve(p, '../wrangler/package.json')))
if (!path) throw Error('Use npm run test:workerd with an unmodified npm exec installation.')
const dir = resolve(path, '../wrangler')
const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
if (pkg.name !== 'wrangler' || pkg.version !== '4.177.0') throw Error('Expected pinned Wrangler version')
const { unstable_dev } = require(dir)
const local = realpathSync(mkdtempSync(join(tmpdir(), 'bc-worker-')))
const api = resolve('apps/api')
const vars = settings()
const persistTo = join(local, 'db')
const config = join(local,'wrangler.toml')
const script = join(api,'src/index.ts')
let worker
try {
  cpSync(join(api,'wrangler.toml'),config)
  for (const file of ['schema.sql','repositories.sql']) {
    execFileSync(process.execPath, [join(dir,pkg.bin.wrangler),'d1','execute','byeclaude-observatory',
      '--config',config,'--local','--persist-to',persistTo,'--file',join(api,file)],
    { stdio:'pipe', cwd:local, timeout:60000, windowsHide:true })
  }
  worker = await unstable_dev(script, {
    config, ip:'127.0.0.1', port:0, local:true, logLevel:'error', vars, persist:true, persistTo,
    experimental: { disableExperimentalWarning:true, disableDevRegistry:true, watch:false, forceLocal:true },
  })
  await exercise('http://127.0.0.1:' + worker.port, vars)
  console.log('PASS Wrangler ' + pkg.version + ' · local workerd and D1')
} finally {
  await worker?.stop()
  rmSync(local, { force:true,recursive:true,maxRetries:5 })
}
