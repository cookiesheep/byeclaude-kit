import { protectedName, unsafeContent } from './safety.mjs'
import { execFileSync } from 'node:child_process'
import { TextDecoder } from 'node:util'

// Do not trust working-tree files, attributes, textconv, or Git replacement objects.
const git = (args, input) => execFileSync('git', ['--no-replace-objects', ...args], {
  input, maxBuffer: 128 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
})
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const records = args => utf8.decode(git(args)).split('\0').filter(Boolean)

function inspectFile(mode, path) {
  if (mode !== '100644' && mode !== '100755') return 'link or non-regular file'
  if (protectedName(path)) return 'protected filename'
}

// The batch protocol uses byte lengths. No file names or blob data are logged.
function inspectObjects(entries, expectedType = 'blob') {
  if (!entries.length) return
  const data = git(['cat-file', '--batch'], entries.join('\n') + '\n')
  let offset = 0
  for (const oid of entries) {
    const end = data.indexOf(10, offset)
    if (end < 0) throw Error()
    const [hash, type, length] = data.toString('ascii', offset, end).split(' ')
    const size = Number(length)
    if (hash !== oid || type !== expectedType || !Number.isSafeInteger(size) || size < 0) throw Error()
    offset = end + 1
    if (data[offset + size] !== 10) throw Error()
    const problem = unsafeContent(data.subarray(offset, offset + size))
    if (problem) return problem
    offset += size + 1
  }
  if (offset !== data.length) throw Error()
}

function history() {
  if (utf8.decode(git(['rev-parse','--is-shallow-repository'])).trim() !== 'false') {
    return 'full history required'
  }
  const commits = utf8.decode(git(['rev-list', '--all'])).trim().split('\n').filter(Boolean)
  const objects = new Set()
  for (const sha of commits) {
    for (const record of records(['ls-tree', '-rz', sha])) {
      const match = /^(\d+) blob ([a-f0-9]{40,64})\t(.+)$/s.exec(record)
      if (!match) throw Error()
      const [, mode, oid, path] = match
      const reason = inspectFile(mode, path)
      if (reason) return reason
      objects.add(oid)
    }
  }
  const tags = utf8.decode(git(['for-each-ref','--format=%(objecttype) %(objectname)','refs/tags']))
    .split('\n').filter(line => line.startsWith('tag ')).map(line => line.slice(4))
  const problem = inspectObjects(commits, 'commit') || inspectObjects(tags, 'tag') || inspectObjects([...objects])
  if (problem) return problem
  console.log('Safety scan passed for ' + commits.length + ' reachable commits, ' + tags.length +
    ' annotated tags and ' + objects.size + ' distinct blobs.')
}

function scan() {
  const all = process.argv.includes('--all')
  const changed = all ? null : new Set(records([
    'diff', '--cached', '--no-renames', '--no-ext-diff', '--name-only', '--diff-filter=ACMRTUXB', '-z',
  ]))
  const entries = []
  for (const record of records(['ls-files', '--stage', '-z'])) {
    const match = /^(\d+) ([a-f0-9]{40,64}) ([0-3])\t(.+)$/s.exec(record)
    if (!match) throw Error()
    const [, mode, oid, stage, path] = match
    if (changed && !changed.has(path)) continue
    if (stage !== '0') throw Error()
    changed?.delete(path)
    const problem = inspectFile(mode, path)
    if (problem) return problem
    entries.push(oid)
  }
  if (changed?.size) throw Error()
  const reason = inspectObjects(entries)
  if (reason) return reason
  console.log('Safety scan passed for ' + entries.length + ' indexed files.')
}

try {
  const reason = process.argv.includes('--history') ? history() : scan()
  if (reason) {
    console.error('Safety scan blocked this commit (' + reason + '). Review the Git index locally.')
    process.exitCode = 1
  }
} catch {
  console.error('Cannot inspect all required Git objects. Commit blocked.')
  process.exitCode = 1
}
