import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'

export type Target = 'codex' | 'gemini' | 'cursor'

export interface Homes {
  home: string
  project: string
  claude: string
  codex: string
  sqlite: string
  state: string
  gemini: string
  cursor: string
  agents: string
  claudeJson: string
  projectSlug: string
}

export function pathApi(platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' ? win32 : posix
}

export function mapPath(input: string, platform: NodeJS.Platform = process.platform, wsl = !!process.env.WSL_DISTRO_NAME) {
  if (platform === 'linux' && wsl && /^[a-z]:[\\/]/i.test(input)) {
    return '/mnt/' + input[0]!.toLowerCase() + '/' + input.slice(3).replaceAll('\\', '/')
  }
  if (platform === 'win32' && /^\/mnt\/[a-z]\//i.test(input)) {
    return input[5]!.toUpperCase() + ':\\' + input.slice(7).replaceAll('/', '\\')
  }
  return input
}

export function projectSlug(project: string, override?: string) {
  if (override !== undefined && override !== '') {
    if (/[/\\:\0]/.test(override) || /^\.+$/.test(override)) throw Error('Invalid project folder name')
    return override
  }
  return project.replace(/[^A-Za-z0-9]/g, '-')
}

export type HomeOptions = Partial<Homes> & { platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv }
export function resolveHomes(opts: HomeOptions = {}): Homes {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const path = pathApi(platform)
  const expand = (p: string) => mapPath(p, platform, !!env.WSL_DISTRO_NAME || !!env.WSL_INTEROP)
  const home = path.resolve(expand(opts.home || (platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir()))
  const abs = (p: string) => path.resolve(expand(/^~[\\/]/.test(p) ? path.join(home, p.slice(2)) : p))
  const project = abs(opts.project || process.cwd())
  const claude = abs(opts.claude || env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'))
  const codex = abs(opts.codex || env.CODEX_HOME || path.join(home, '.codex'))
  return {
    home, project, claude, codex,
    sqlite: abs(opts.sqlite || env.CODEX_SQLITE_HOME || codex),
    state: abs(opts.state || env.BYECLAUDE_HOME || path.join(home, '.byeclaude-kit')),
    gemini: abs(opts.gemini || path.join(env.GEMINI_CLI_HOME || home, '.gemini')),
    cursor: abs(opts.cursor || path.join(home, '.cursor')),
    agents: abs(opts.agents || path.join(home, '.agents')),
    claudeJson: abs(opts.claudeJson || path.join(home, '.claude.json')),
    projectSlug: projectSlug(project, opts.projectSlug || env.CLAUDE_CODE_PROJECT_DIR_NAME),
  }
}

export function sameDirectory(left: string, right: string, platform = process.platform) {
  const path = pathApi(platform)
  const comparable = (p: string) => {
    let abs = path.resolve(mapPath(p, platform))
    if (platform === process.platform) {
      try { abs = realpathSync.native(abs) } catch { /* A session may reference a moved project. */ }
    }
    return platform === 'win32' ? abs.replace(/^\\\\\?\\/, '').toLowerCase() : abs
  }
  return comparable(left) === comparable(right)
}

/** Enumerate transcripts, not subagent logs. A long-path slug may have a client-specific hash. */
export function discoverSessions(homes: Homes, allProjects = false) {
  const path = pathApi()
  const root = path.join(homes.claude, 'projects')
  const found: string[] = []
  const stat = lstatSync(root, { throwIfNoEntry: false })
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return found
  for (const sub of readdirSync(root, { withFileTypes: true })) {
    if (!sub.isDirectory() || sub.isSymbolicLink()) continue
    const same = process.platform === 'win32'
      ? sub.name.toLowerCase() === homes.projectSlug.toLowerCase() : sub.name === homes.projectSlug
    const longName = homes.projectSlug.length > 200 && sub.name.startsWith(homes.projectSlug.slice(0, 200))
    if (!allProjects && !same && !longName) continue
    const folder = path.join(root, sub.name)
    for (const ent of readdirSync(folder, { withFileTypes: true })) {
      if (!ent.isFile() || ent.isSymbolicLink() || !/\.jsonl$/i.test(ent.name) || /^agent-/.test(ent.name)) continue
      const file = path.join(folder, ent.name)
      if (!allProjects) {
        // Different Unicode directories or punctuation can produce identical sanitized slugs.
        const recorded = recordedDirectory(readFileSync(file, 'utf8'))
        if (recorded && !sameDirectory(recorded, homes.project)) continue
        if (!same && !recorded) continue
      }
      found.push(file)
    }
  }
  return found.sort()
}

export function recordedDirectory(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('"cwd"')) continue
    try {
      const row = JSON.parse(line)
      if (!row?.isSidechain && typeof row?.cwd === 'string' && row.cwd) return row.cwd
    } catch { /* Skip an unparsable record, as in the canonical reader. */ }
  }
  return undefined
}
