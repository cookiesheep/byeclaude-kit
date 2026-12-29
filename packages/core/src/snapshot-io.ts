import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync,
  mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

const windows = process.platform === 'win32'
export const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
export const isCode = (err: unknown, code: string) => (err as NodeJS.ErrnoException)?.code === code
export const key = (path: string) => windows ? path.toLowerCase() : path

export class SnapshotConflict extends Error {
  readonly code = 'SNAPSHOT_CONFLICT'
  constructor(message: string) {
    super(message)
    this.name = 'SnapshotConflict'
  }
}

export function within(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

function absolute(path: string) {
  if (!path || path.includes('\0')) throw Error('Invalid snapshot path')
  const full = resolve(path)
  if (windows) {
    // Reject alternate streams and path aliases that can bypass a lexical scope check.
    const tail = full.slice(parse(full).root.length)
    if (tail.split(sep).some(part => /[:<>|"?*]|[. ]$|^(?:aux|prn|con|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))) {
      throw Error('Unsafe Windows snapshot path')
    }
  }
  return full
}

function stat(path: string) {
  const value = lstatSync(path, { throwIfNoEntry: false })
  if (value?.isSymbolicLink()) throw Error('Refusing symbolic link or junction')
  return value
}

// Only an explicitly supplied root (e.g. an aliased home or project) is trusted as an alias.
// If the root is missing, resolve only the existing ancestor and retain its absent suffix.
function trusted(path: string) {
  const base = absolute(path)
  let existing = base
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    if (dirname(existing) === existing) throw Error('Unavailable snapshot root')
    existing = dirname(existing)
  }
  const canonical = realpathSync.native(existing)
  if (!stat(canonical)?.isDirectory()) throw Error('Snapshot root is not a directory')
  return { base, canonical: resolve(canonical, relative(existing, base)) }
}

export function scope(roots: readonly string[]) {
  if (!roots.length) throw Error('Snapshot needs at least one allowed root')
  const aliases: ReturnType<typeof trusted>[] = []
  for (const base of roots.map(absolute).sort((a, b) => a.length - b.length)) {
    // Derived homes (e.g. a tool directory under HOME) must not turn an untrusted
    // intermediate link into a second trusted root simply by also being listed.
    if (aliases.some(a => within(a.base, base) || within(a.canonical, base))) continue
    aliases.push(trusted(base))
  }
  const directories = [...new Set(aliases.map(alias => alias.canonical))]
  const projectPath = (path: string) => {
    const full = absolute(path)
    for (const { base, canonical } of aliases) {
      if (within(base, full)) return resolve(canonical, relative(base, full))
    }
    if (directories.some(root => within(root, full))) return full
    throw Error('Snapshot path is outside the allowed roots')
  }
  return { directories, projectPath }
}

export function localPath(path: string) {
  const full = absolute(path)
  const roots = [tmpdir(), homedir(), ...(process.platform === 'darwin' ? ['/tmp', '/var', '/etc'] : [])]
    .sort((a, b) => b.length - a.length)
  const base = roots.find(root => within(root, full))
  return base ? scope([base]).projectPath(full) : full
}

// lstat each existing component before opening any leaf. Never recursively create through
// a pre-existing link. Explicitly record directories actually created by this transaction.
export function directories(path: string, create?: (path: string) => void) {
  const root = parse(path).root
  let current = root
  for (const part of relative(root, path).split(sep)) {
    if (!part) continue
    current = join(current, part)
    if (stat(current) === undefined) {
      if (!create) return false
      create(current)
    }
    if (!stat(current)?.isDirectory()) throw Error('A snapshot parent is not a regular directory')
  }
  return true
}

export function mkdir(path: string) {
  try {
    mkdirSync(path, { mode: 0o700 })
    return true
  } catch (err) {
    if (isCode(err, 'EEXIST') && stat(path)?.isDirectory()) return false
    throw err
  }
}

// Windows ignores POSIX creation modes. Apply an inheritable ACL to newly created private
// directories before writing the first byte. Run the OS utilities directly, without a shell.
let sid: string | undefined
export function protect(path: string) {
  const info = stat(path)
  if (!info?.isDirectory()) throw Error('Missing private directory')
  if (!windows) {
    if (process.getuid && info.uid !== process.getuid()) throw Error('Snapshot directory has a different owner')
    if (info.mode & 0o077) chmodSync(path, 0o700)
    if ((stat(path)?.mode ?? 0o077) & 0o077) throw Error('Cannot secure private snapshot permissions')
    return
  }
  const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const run = (name: string, args: string[]) => execFileSync(join(system, name + '.exe'), args, {
    encoding: 'utf8', windowsHide: true, stdio: 'pipe', timeout: 10000,
  })
  try {
    sid ??= run('whoami', ['/user', '/fo', 'csv', '/nh']).match(/S-1-[0-9-]+/)?.[0]
    if (!sid) throw Error('Unrecognized account')
    run('icacls', [path, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'])
  } catch {
    throw Error('Cannot secure private snapshot ACL')
  }
}

const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

// NTFS file IDs can exceed Number.MAX_SAFE_INTEGER. Some Windows builds of Node 22
// also return dev=0 for a path while fstat exposes the real volume serial number.
// Obtain that number from an independent handle without dropping the device check.
function fileStat(path: string) {
  const named = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (named?.isSymbolicLink()) throw Error('Refusing symbolic link or junction')
  if (!windows || !named?.isFile() || named.dev !== 0n) return named
  const fd = openSync(path, readFlags)
  try {
    const result = fstatSync(fd, { bigint: true })
    if (!result.isFile() || named.ino !== result.ino || named.birthtimeNs !== result.birthtimeNs) {
      throw new SnapshotConflict('File identity changed during volume lookup')
    }
    return result
  } finally { closeSync(fd) }
}

export function readRegular(path: string) {
  if (!directories(dirname(path))) return null
  const before = fileStat(path)
  if (!before) return null
  if (!before.isFile()) throw Error('Refusing non-regular snapshot file')
  const fd = openSync(path, readFlags)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) {
      throw new SnapshotConflict('File identity changed before opening')
    }
    const data = readFileSync(fd)
    const end = fstatSync(fd, { bigint: true })
    const now = fileStat(path)
    if (!now?.isFile() || end.ino !== now.ino || end.dev !== now.dev || opened.mtimeNs !== end.mtimeNs ||
        BigInt(data.byteLength) !== end.size || now.size !== end.size) {
      throw new SnapshotConflict('File changed while reading')
    }
    return { data, hash: digest(data), mode: Number(end.mode & 0o777n), links: Number(end.nlink) }
  } finally {
    closeSync(fd)
  }
}

export function assertVersion(path: string, hash: string | null, mode?: number) {
  const actual = readRegular(path)
  if ((actual?.hash ?? null) !== hash || (mode !== undefined && !windows && actual?.mode !== mode)) {
    throw new SnapshotConflict('File changed after planning. Review your changes before retrying.')
  }
  if (actual && actual.links > 1) throw new SnapshotConflict('Refusing a multiply-linked target')
}

export function syncParent(path: string) {
  if (windows) return
  const fd = openSync(dirname(path), constants.O_RDONLY)
  try {
    fsyncSync(fd)
  } catch (err) {
    if (!isCode(err, 'EINVAL') && !isCode(err, 'ENOTSUP')) throw err
  } finally {
    closeSync(fd)
  }
}

export function writeNew(path: string, data: Uint8Array | string, mode = 0o600) {
  if (!directories(dirname(path))) throw Error('Missing snapshot directory')
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, data)
    if (!windows) fchmodSync(fd, mode)
    fsyncSync(fd)
  } catch (err) {
    closeSync(fd)
    unlinkSync(path)
    throw err
  }
  closeSync(fd)
  syncParent(path)
}

export function temporary(path: string, suffix: string) {
  return join(dirname(path), '.byeclaude-kit-' + suffix + '.tmp')
}

// On a restricted Windows volume without hard links, claim the absent name exclusively.
// A crash between reservation and installation can leave an empty file. Recovery treats
// that as a conflict instead of guessing whether a user created it.
function reserveAndPublish(temp: string, path: string) {
  const fd = openSync(path, 'wx', 0o600)
  // Windows blocks replacement while the destination's write handle is open.
  const reserved = (() => {
    try { return fstatSync(fd, { bigint: true }) } finally { closeSync(fd) }
  })()
  const ours = () => {
    const actual = fileStat(path)
    return actual?.isFile() && actual.ino === reserved.ino && actual.dev === reserved.dev &&
      actual.size === 0n && actual.nlink === 1n && actual.birthtimeNs === reserved.birthtimeNs
  }
  let installed = false
  try {
    if (!ours()) throw new SnapshotConflict('Exclusive reservation changed')
    renameSync(temp, path)
    installed = true
  } finally {
    if (!installed && ours()) unlinkSync(path)
  }
}

export function publish(path: string, data: Uint8Array | string, expected: string | null,
  mode = 0o600, suffix: string = randomUUID(), expectedMode?: number,
) {
  const temp = temporary(path, suffix)
  writeNew(temp, data, mode)
  try {
    assertVersion(path, expected, expectedMode)
    // link is an exclusive publication, unlike rename which would overwrite a racing create.
    // Existing files are replaced with a flushed sibling, never truncated in place.
    if (expected === null) {
      try {
        linkSync(temp, path)
      } catch (err) {
        // Never retry a collision or replace an unreserved name.
        if (!windows || !(isCode(err, 'EPERM') || isCode(err, 'ENOTSUP'))) throw err
        reserveAndPublish(temp, path)
      }
    } else renameSync(temp, path)
  } finally {
    try { unlinkSync(temp) } catch (err) { if (!isCode(err, 'ENOENT')) throw err }
  }
  syncParent(path)
}

export function removeIfEmpty(path: string) {
  if (!directories(path)) return
  try {
    rmdirSync(path)
  } catch (err) {
    if (!isCode(err, 'ENOTEMPTY') && !isCode(err, 'ENOENT') && !isCode(err, 'EEXIST')) throw err
  }
}

export function scratchId(id: string, position: number) {
  if (basename(id) !== id || !Number.isSafeInteger(position)) throw Error('Invalid snapshot reference')
  return id + '-' + position
}
