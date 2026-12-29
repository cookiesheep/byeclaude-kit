import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dist = 'apps/observatory/dist'
const compiled = 'apps/api/dist'
const ui = join(dist, 'ui')
mkdirSync(ui, { recursive: true })

// The Pages upload contains a short allow-list, never a copy of the Worker tree.
const publicFiles = ['index.html','theme.css','mark.svg','_headers','_routes.json','_redirects']
for (const file of publicFiles) copyFileSync(join('apps/observatory/public', file), join(dist, file))
const uiFiles = []
for (const file of readdirSync('apps/observatory/src')) {
  if (!/^[a-z0-9-]+\.ts$/.test(file)) continue
  const target = file.replace(/\.ts$/, '.js')
  const module = readFileSync(join(compiled, 'apps/observatory/src', target), 'utf8')
    .replaceAll('../../../packages/cli/src/receipt.js', './receipt.js')
  if (/(?:from\s+|import\s*\(?\s*)['"](?:\.\.\/|node:|https?:)/.test(module)) throw Error('Unexpected browser import')
  writeFileSync(join(ui, target), module)
  uiFiles.push(target)
}
for (const file of ['receipt.js','receipt-font.js']) {
  copyFileSync(join(compiled, 'packages/cli/src', file), join(ui, file))
  uiFiles.push(file)
}
for (const [dir, allowed] of [[dist, [...publicFiles,'ui']], [ui, uiFiles]]) {
  if (readdirSync(dir).some(name => !allowed.includes(name))) throw Error('Unexpected file in Pages upload. Inspect the output directory.')
}
if (!existsSync(join(ui, 'main.js'))) throw Error('Missing browser entry')
console.log('Pages bundle ready · ' + publicFiles.length + ' public assets and ' + uiFiles.length + ' browser modules')
