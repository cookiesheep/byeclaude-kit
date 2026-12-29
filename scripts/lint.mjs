import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

let checked = 0
function lint(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['dist', 'node_modules', '.wrangler', 'coverage'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) lint(path)
    if (!entry.isFile() || !/\.(?:[cm]?js|ts|json)$/.test(entry.name)) continue
    const code = readFileSync(path, 'utf8')
    if (path.endsWith('.json')) JSON.parse(code)
    if (/\.[cm]?js$/.test(path)) execFileSync(process.execPath, ['--check', path])
    if (/^(?:<{7} |>{7} |={7}$)|^\s*\/\/\s*@ts-(?:nocheck|ignore)\b/m.test(code)) {
      throw Error('Merge markers or disabled type checks in ' + path)
    }
    checked++
  }
}
for (const dir of ['packages','apps','scripts','tests']) lint(dir)
console.log('Checked ' + checked + ' files')
