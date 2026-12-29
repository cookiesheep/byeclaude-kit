import { lstatSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** The marker may be a directory or a worktree pointer. If present, an ignore check
 * must succeed before the caller treats project configuration as shareable. */
export function repositoryRoot(start: string): string | undefined {
  let dir = resolve(start)
  while (dirname(dir) !== dir) {
    try {
      if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return dir
    } catch { break } // Do not continue across an inaccessible volume boundary.
    dir = dirname(dir)
  }
  return undefined
}

function available(path: string) {
  try { return realpathSync.native(path) } catch { return undefined }
}
const injected = /(?:^|[\\/])node_modules[\\/]\.bin(?:[\\/]|$)/i

/** Exclude worktree executables, PATH shims injected by npm, and links pointing into them.
 * The caller can still choose its own Codex installation explicitly. */
export function trustedProgram(project: string, candidates: (folder: string) => string[]) {
  const roots = [project, process.cwd()].map(p => repositoryRoot(p) ?? resolve(p))
    .flatMap(p => [p, available(p) ?? p])
  const unsafe = (file: string) => injected.test(file) || roots.some(root => {
    const rel = relative(root, file)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
  })
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory) || unsafe(directory)) continue
    for (const file of candidates(directory)) {
      if (unsafe(file)) continue
      const target = available(file)
      if (!target || unsafe(target)) continue
      try {
        const stat = statSync(target)
        if (stat.isFile() && (process.platform === 'win32' || stat.mode & 0o111)) return target
      } catch { /* A missing or inaccessible executable is never a usable fallback. */ }
    }
  }
  return undefined
}
export function trustedGit(project: string) {
  const path = trustedProgram(project, dir => [join(dir, process.platform === 'win32' ? 'git.exe' : 'git')])
  if (!path) throw Error('Install Git on PATH outside the audited repository.')
  return path
}
