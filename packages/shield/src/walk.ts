import { lstatSync, readdirSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'
import { directories, localPath, readRegular } from '../../core/src/snapshot-io.js'

const ignore = /^(?:\.git|\.svn|\.hg|\.idea|\.vscode|\.cache|\.venv|__pycache__|\.next|\.nuxt|\.turbo|\.wrangler|\.omx|\.terraform|\.yarn|venv|bower_components|node_modules|dist|build|out|target|coverage|tmp|temp|vendor(?:ed|s)?|third[-_ ]?party|external|externals|deps|generated|\.byeclaude.*|byeclaude-edge)$/i
const ignoredFile = /^(?:\.env.*|auth\.json|id_(?:rsa|ed25519).*|.*\.(?:pem|key|crt|pfx|p12|sqlitedb|db|sqlite|jsonl)|.*\.(?:min|bundle|generated|gen)\.[^.]+)$/i

export function excluded(file: string): boolean {
  const parts = file.split(/[\\/]/)
  return parts.some(name => ignore.test(name)) || ignoredFile.test(parts.at(-1) ?? '')
}

export const slashPath = (path: string) => path.split(sep).join('/')

export function tree(root: string, options: { limit?: number, omit?: (file: string) => boolean } = {}) {
  const paths: string[] = []
  let skipped = 0
  if (!directories(localPath(root))) throw Error('Project directory does not exist')
  function visit(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const rel = slashPath(relative(root, path))
      if (entry.isSymbolicLink() || excluded(rel) || options.omit?.(rel)) { skipped++; continue }
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) paths.push(path)
      if (paths.length > (options.limit ?? 200000)) throw Error('Select a narrower project directory')
    }
  }
  visit(root)
  return { paths: paths.sort(), skipped }
}

export function readText(path: string, max = 8 * 1024 * 1024) {
  const absolute = localPath(path)
  const st = lstatSync(absolute, { throwIfNoEntry: false })
  if (!st?.isFile() || st.nlink !== 1 || st.size > max) return
  const f = readRegular(absolute)
  if (!f || f.links > 1 || f.data.includes(0)) return
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(f.data) }
  catch { return }
  return { text, hash: f.hash, name: basename(path) }
}
