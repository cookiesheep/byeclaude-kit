import { chmodSync, copyFileSync, existsSync, readFileSync } from 'node:fs'
import { VERSION } from '../packages/cli/dist/core/src/version.js'

const target = 'packages/cli/'
if (JSON.parse(readFileSync(target + 'package.json', 'utf8')).version !== VERSION) throw Error('Version mismatch')
for (const name of ['LICENSE', 'README.md']) {
  if (existsSync(name)) copyFileSync(name, target + name)
}
chmodSync(target + 'dist/cli/src/main.js', 0o755)
