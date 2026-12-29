import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'

/** Only fixed, non-secret diagnostics from this class may be sent to the Actions log. */
export class IncrementalError extends Error {}
const history = 'Missing Git history. Use actions/checkout with fetch-depth: 0 and check the base and head commits.'
const unreadable = 'Could not read complete Git objects. Check repository access and use fetch-depth: 0.'
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const miB = 1024 * 1024

// On Windows a bare git.exe could resolve to an executable in the checkout.
function executable(root: string) {
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue
    try {
      const file = realpathSync.native(join(folder, process.platform === 'win32' ? 'git.exe' : 'git'))
      const rel = relative(root, file)
      if (isAbsolute(rel) || rel.startsWith('..' + sep)) return file
    } catch { /* continue searching absolute PATH entries */ }
  }
  throw new IncrementalError('Install Git on PATH outside the audited repository.')
}

interface Blob { id: string, bytes: number, linked: boolean }
export type Tree = Map<string, Blob>
export function gitObjects(workspace: string) {
  let root: string
  try { root = realpathSync.native(workspace) }
  catch { throw new IncrementalError('Choose an existing Git repository root.') }
  const git = executable(root)
  function run(args: string[], input?: string, maxBuffer = 48 * miB) {
    try {
      return execFileSync(git, ['--no-replace-objects', '--no-pager', '-c', 'core.fsmonitor=false',
        '-c', 'safe.directory=' + root.replaceAll('\\', '/'), '-C', root, ...args], {
        input, windowsHide: true, stdio: 'pipe', timeout: 60000, maxBuffer,
        env: {
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1',
          // Git for Windows understands /dev/null, but rejects Node's Windows devNull path.
          GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
        },
      })
    } catch { throw new IncrementalError(unreadable) }
  }
  if (run(['rev-parse', '--show-prefix']).toString().trim()) {
    throw new IncrementalError('Run at the repository root and set scope for a source subdirectory.')
  }
  function commit(ref: string) {
    if (ref.length > 256 || !/^[\w][\w./-]*(?:[~^]\d*)*$/.test(ref) || ref.includes('..')) {
      throw new IncrementalError('Expected a Git commit SHA or a simple local revision.')
    }
    let id
    try { id = run(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).toString().trim() }
    catch { throw new IncrementalError(history) }
    if (!oid.test(id)) throw new IncrementalError(history)
    return id
  }
  function commonAncestor(a: string, b: string) {
    let id
    try { id = run(['merge-base', a, b]).toString().trim() }
    catch { throw new IncrementalError(history) }
    if (!oid.test(id)) throw new IncrementalError(history)
    return id
  }

  function tree(id: string) {
    // Raw tree entries keep rename destinations visible; never follow links, submodules or filters.
    const bytes = run(['ls-tree', '--full-tree', '-rlz', id])
    const result: Tree = new Map()
    let listing
    try { listing = utf8.decode(bytes) }
    catch { throw new IncrementalError('Git paths must use UTF-8 for an incremental audit.') }
    for (const row of listing.split('\0')) {
      if (!row) continue
      const match = /^(100644|100755|120000) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(row)
      if (!match) {
        if (/^160000 commit /.test(row)) continue
        throw new IncrementalError(unreadable)
      }
      if (result.size >= 250000 || !oid.test(match[2]!)) throw new IncrementalError(unreadable)
      result.set(match[4]!, { id: match[2]!, bytes: Number(match[3]), linked: match[1] === '120000' })
    }
    return result
  }

  function read(selected: Tree, accept: (file: string, content: Uint8Array) => void) {
    if (!selected.size) return
    const requests: string[] = []
    let size = 0
    for (const blob of selected.values()) {
      if (blob.linked) throw new IncrementalError('Linked objects cannot be used as audit evidence.')
      size += blob.bytes
      if (blob.bytes > 64 * miB || size > 192 * miB || requests.length >= 50000) {
        throw new IncrementalError('Git audit exceeded its file or byte budget. Split this change before merging.')
      }
      requests.push(blob.id)
    }
    // --batch emits raw blob bytes (no checkout, smudge, textconv, or diff drivers).
    const data = run(['cat-file', '--batch'], requests.join('\n') + '\n', size + requests.length * 128 + 65536)
    let offset = 0
    for (const [file, blob] of selected) {
      const end = data.indexOf(10, offset)
      if (end < 0 || data.toString('ascii', offset, end) !== blob.id + ' blob ' + blob.bytes) {
        throw new IncrementalError(unreadable)
      }
      const start = end + 1
      offset = start + blob.bytes + 1
      if (data[offset - 1] !== 10) throw new IncrementalError(unreadable)
      accept(file, data.subarray(start, offset - 1))
    }
    if (offset !== data.length) throw new IncrementalError(unreadable)
  }
  return { commit, commonAncestor, tree, read }
}
