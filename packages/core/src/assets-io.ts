import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Homes, Target } from './paths.js'
import { looksSensitive } from './sensitive.js'
import type { FileChange } from './snapshot.js'

export function hash(input: string | Uint8Array) {
  return createHash('sha256').update(input).digest('hex')
}

export function inside(root: string, file: string) {
  const local = relative(root, file)
  return local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local)
}

export const portable = (s: string) => s.split(sep).join('/')
export const canonical = (p: string) => process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)
export const excluded = /^(?:\.git|\.hg|\.svn|node_modules|bower_components|vendor|__pycache__|\.venv|venv|\.cache|\.next|\.turbo|build|dist|out|target|coverage|\.tox|\.ssh|\.aws|\.config|\.gnupg|\.kube|\.idea|\.vscode|\.local|\.trash|\.omx|\.byeclaude-kit)$/i
export const privateName = /^(?:\.env.*|\.npmrc|\.netrc|credentials.*|auth\.json|id_(?:rsa|ed25519|ecdsa).*|.*\.(?:key|pam|pem|pfx|p12|sqlite|db|log|kdbx|jsonl))$/i
export const unsafeLeaf = (s: string) => /[\\/\p{Cc}:]|[. ]$/u.test(s) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)
export function decode(bytes: Uint8Array) {
  if (bytes.includes(0)) return
  try { return new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { return undefined }
}

type FileState = Buffer | null | undefined
type Slot = { file: string, kind: string, scope: 'shared' | 'private', content: string, origin: string }
export interface AssetPlan {
  changes: FileChange[]
  warnings: string[]
  stats: { skills: number, commands: number, rules: number, memoryChars: number }
}

function hasRepository(path: string) {
  for (let dir = path; dir !== dirname(dir); dir = dirname(dir)) {
    try {
      if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return true
    } catch {
      // Stop at a restricted volume boundary rather than listing unrelated user files.
      break
    }
  }
  return false
}

export class Assets {
  readonly changes = new Map<string, FileChange>()
  readonly warnings = new Set<string>()
  readonly targets: Set<Target>
  readonly homes: Homes
  readonly privateBase: string
  readonly stats = { skills: 0, commands: 0, rules: 0, memoryChars: 0 }
  readonly privateDrafts = new Set<string>()
  readonly memoryRoots = new Set<string>()
  readonly memoryBodies = new Set<string>()
  readonly ruleChanges = new Set<string>()
  readonly #slots = new Map<string, Slot[]>()
  readonly #roots: string[]
  readonly #ignored = new Set<string>()
  readonly #existing = new Map<string, FileState>()
  #total = 0
  #directories = 0
  constructor(homes: Homes, targets: readonly Target[]) {
    this.homes = homes
    this.targets = new Set(targets)
    this.privateBase = join(homes.state, 'assets')
    this.#roots = [homes.home, homes.project, homes.claude, homes.codex, homes.cursor,
      homes.gemini, homes.agents, homes.state].map(p => resolve(p)).sort((a, b) => b.length - a.length)
    if (this.safe(homes.project) && hasRepository(homes.project)) {
      // Query names only, with filesystem-monitor execution disabled. A local ignore marks material
      // which could otherwise be made public by copying it to a newly tracked root instruction file.
      try {
        const data = execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', homes.project, 'ls-files',
          '--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory', '-z', '--', '.'], {
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
          encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 * 1024,
        })
        for (const name of data.split('\0')) if (name) this.#ignored.add(canonical(resolve(homes.project, name)))
      } catch {
        this.warn('Cannot verify ignored paths. Project assets will remain private drafts.')
        this.#ignored.add(canonical(homes.project))
      }
    }
  }

  warn(message: string) { this.warnings.add(message) }

  ignored(file: string): boolean {
    for (let item = resolve(file); inside(this.homes.project, item); item = dirname(item)) {
      if (this.#ignored.has(canonical(item))) return true
      if (item === dirname(item)) break
    }
    return false
  }

  // lstat every path segment. Checking the final file alone would follow a directory junction.
  safe(file: string): boolean {
    const root = this.#roots.find(p => inside(p, file))
    if (!root) return false
    let part = root
    try {
      for (const piece of ['', ...relative(root, file).split(sep).filter(Boolean)]) {
        if (piece && unsafeLeaf(piece)) return false
        if (piece) part = join(part, piece)
        const stat = lstatSync(part, { throwIfNoEntry: false })
        if (!stat) break
        if (stat.isSymbolicLink()) {
          this.warn('Skipped a symbolic link or directory junction. Its target was not read.')
          return false
        }
        if (stat.isFile() && stat.nlink > 1) {
          this.warn('Skipped a hard-linked asset.')
          return false
        }
      }
      return true
    } catch {
      this.warn('Skipped an inaccessible path.')
      return false
    }
  }

  entries(dir: string) {
    if (!this.safe(dir)) return []
    try {
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return []
      if (++this.#directories > 50_000) throw Error('Asset directory limit exceeded')
      return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    } catch (err) {
      if (this.#directories > 50_000) throw err
      this.warn('An asset directory is unreadable.')
      return []
    }
  }

  existing(file: string): FileState {
    const key = canonical(file)
    if (this.#existing.has(key)) return this.#existing.get(key)
    if (!this.safe(file)) return undefined
    try {
      const st = lstatSync(file, { throwIfNoEntry: false })
      if (!st) { this.#existing.set(key, null); return null }
      if (!st.isFile() || st.size > 16 * 1024 * 1024) {
        this.warn('Skipped a non-regular or over-16 MiB asset.')
        return undefined
      }
      const data = readFileSync(file)
      this.#total += data.byteLength
      this.#existing.set(key, data)
      return data
    } catch {
      this.warn('An asset is unreadable. The original was left in place.')
      return undefined
    } finally {
      if (this.#total > 256 * 1024 * 1024) throw Error('Asset batch exceeds 256 MiB. Select a smaller project.')
    }
  }

  source(file: string): Buffer | undefined {
    if (privateName.test(basename(file))) {
      this.warn('A protected filename was excluded from the asset plan.')
      return
    }
    const data = this.existing(file)
    if (!data) return
    if (looksSensitive(data)) {
      this.warn('Potential plaintext secret in a source asset. Excluded the file without logging its contents.')
      return
    }
    return data
  }

  text(file: string) {
    const bytes = this.source(file)
    if (!bytes) return
    const value = decode(bytes)
    if (value === undefined) this.warn('An instruction file is not valid UTF-8 text. Its original was kept.')
    return value
  }

  add(file: string, data: string | Uint8Array, kind: string, mode = 0o600, merge = false) {
    const previous = this.existing(file)
    if (previous === undefined) return false
    const bytes = Buffer.from(data)
    if (previous?.equals(bytes)) return false
    const key = canonical(file)
    const pending = this.changes.get(key)
    if (pending || (previous && !merge)) {
      if (!pending || !bytes.equals(Buffer.from(pending.data))) this.warn('Asset conflict. A different destination file was preserved.')
      return false
    }
    this.changes.set(key, { path: file, data, kind, beforeHash: previous ? hash(previous) : null,
      ...(previous ? {} : { mode }) })
    return true
  }

  draft(scope: string, source: string, data: string | Uint8Array, extension = '.md') {
    const path = join(this.privateBase, 'review', scope, hash(source).slice(0, 16) + '-' + hash(data).slice(0, 12) + extension)
    this.privateDrafts.add(portable(relative(this.privateBase, path)))
    this.add(path, data, 'asset-review')
  }

  section(slot: Slot) {
    const key = canonical(slot.file)
    const existing = this.#slots.get(key) ?? []
    if (existing.some(row => row.origin === slot.origin)) return
    existing.push(slot)
    this.#slots.set(key, existing)
  }

  flush() {
    const byteSizes = new Map<string, number>()
    for (const slots of this.#slots.values()) {
      const { file, kind, scope } = slots[0]!
      const before = this.existing(file)
      const text = before === null ? '' : before && decode(before)
      if (text === undefined) {
        this.warn('Destination instructions cannot be safely merged.')
        for (const s of slots) this.draft('instructions', s.origin, s.content)
        continue
      }
      const nl = text.includes('\r\n') ? '\r\n' : '\n'
      let out = text
      for (const slot of slots) {
        if (text.trim() === slot.content.trim()) continue
        const id = hash(slot.origin).slice(0, 20)
        const prefix = '<!-- byeclaude-kit ' + id + ' '
        const end = '<!-- /byeclaude-kit ' + id + ' -->'
        const content = slot.content.trimEnd().replace(/\r\n?|\n/g, nl) + nl
        const section = prefix + hash(content) + ' -->' + nl + content + end
        const original = out
        const start = out.indexOf(prefix)
        const stop = out.indexOf(end)
        if (start < 0 && stop < 0) out += (out ? (out.endsWith('\n') ? nl : nl + nl) : '') + section + nl
        else {
          const body = out.indexOf(' -->' + nl, start) + 4 + nl.length
          const actual = out.slice(body, stop)
          if (start < 0 || stop < body || out.indexOf(prefix, start + 1) !== -1 ||
              out.indexOf(end, stop + 1) !== -1 || out.slice(start, body) !== prefix + hash(actual) + ' -->' + nl) {
            this.warn('A managed instruction block was edited or damaged. Kept it and saved a private draft.')
            this.draft('instructions', slot.origin, slot.content)
            continue
          }
          out = out.slice(0, start) + section + out.slice(stop + end.length)
        }
        if (out !== original && slot.kind === 'rule') this.ruleChanges.add(slot.origin)
      }
      if (basename(file) === 'AGENTS.md') {
        if (this.existing(join(dirname(file), 'AGENTS.override.md'))?.length) {
          this.warn('AGENTS.override.md can shadow the migrated AGENTS.md. Review both files.')
        }
        byteSizes.set(canonical(dirname(file)), Buffer.byteLength(out))
      }
      this.add(file, out, kind, scope === 'private' ? 0o600 : 0o644, true)
    }
    this.stats.rules = this.ruleChanges.size
    for (const [folder, size] of byteSizes) {
      let total = size
      if (inside(this.homes.project, folder)) {
        total += byteSizes.get(canonical(this.homes.codex)) ?? this.existing(join(this.homes.codex, 'AGENTS.md'))?.byteLength ?? 0
        for (let dir = dirname(folder); inside(this.homes.project, dir); dir = dirname(dir)) {
          total += byteSizes.get(dir) ?? this.existing(join(dir, 'AGENTS.md'))?.byteLength ?? 0
          if (dir === dirname(dir)) break
        }
      }
      if (total > 32768) this.warn('Combined Codex instructions exceed the default 32 KiB limit. Review project_doc_max_bytes.')
    }
  }
}
