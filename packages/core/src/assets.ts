import { lstatSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Assets, canonical, excluded, hash, inside, portable, unsafeLeaf, type AssetPlan } from './assets-io.js'
import { expandImports, hasPersonalPath, markdown, pathsOf, rebase } from './assets-markdown.js'
import { memory } from './assets-memory.js'
import { skills } from './assets-skills.js'
import type { Homes, Target } from './paths.js'

export type { AssetPlan } from './assets-io.js'
type Scope = { base: string, global: boolean }

function rule(a: Assets, scope: Scope, source: string, local = false) {
  const raw = a.text(source)
  if (!raw?.trim()) return
  const { global, base } = scope
  const root = global ? a.homes.claude : a.homes.project
  const origin = (global ? 'user/' : 'project/') + portable(relative(root, source))
  if (local || (!global && (a.ignored(source) || hasPersonalPath(raw)))) {
    a.draft('local', origin, raw)
    a.warn('Local, personal or Git-ignored instructions were kept private.')
    return
  }
  const isRule = !/^CLAUDE\.md$/i.test(basename(source)) || inside(join(global ? root : join(base, '.claude'), 'rules'), source)
  const meta = isRule ? markdown(raw) : { valid: true, fields: new Map<string, string[]>(), body: raw.replace(/^\uFEFF/, '') }
  const patterns = pathsOf(meta.fields)
  const unsupported = [...meta.fields.keys()].some(k => !['paths', 'globs', 'description'].includes(k))
  if (!meta.valid || unsupported || !patterns || !meta.body.trim() || /<!--\s*\/?byeclaude-kit\b/i.test(meta.body)) {
    a.draft('conditions', origin, raw)
    a.warn('Unknown, malformed or unsafe rule conditions saved privately. Scope was not broadened.')
    return
  }
  const expanded = expandImports(a, source, meta.body, root, !global)
  const id = hash(origin).slice(0, 14)
  const location = portable(relative(a.homes.project, base))
  let changed = false
  if (a.targets.has('cursor')) {
    if (global) {
      a.draft('cursor', origin, raw, '.mdc')
      a.warn('Cursor user rules require manual import through Settings. A private draft is available.')
    } else {
      const dir = join(a.homes.project, '.cursor', 'rules')
      const file = join(dir, 'byeclaude-' + id + '.mdc')
      const globs = (patterns.length ? patterns : location ? ['**/*'] : []).map(g => {
        const scoped = g.startsWith('/') ? g.slice(1) : g.includes('/') ? g : '**/' + g
        return location ? location + '/' + scoped : scoped
      })
      if (/[\\*?{}[\],!#]/.test(location)) {
        a.draft('cursor', origin, raw, '.mdc')
        a.warn('A directory name has glob syntax. Cursor rule left for private review.')
      } else {
        const description = meta.fields.get('description')?.[0] ?? 'Imported project guidance'
        const content = ['---', 'description: ' + JSON.stringify(description),
          'globs: ' + JSON.stringify(globs.join(',')), 'alwaysApply: ' + !globs.length,
          '---', rebase(expanded, source, file, root).trimEnd(), ''].join('\n')
        const didWrite = a.add(file, content, 'rule', 0o644)
        if (!didWrite && !a.existing(file)?.equals(Buffer.from(content))) a.draft('cursor', origin, content, '.mdc')
        changed ||= didWrite
      }
    }
  }
  for (const target of ['codex', 'gemini'] as const) {
    if (!a.targets.has(target)) continue
    const targetRoot = global ? a.homes[target] : base
    const fileName = target === 'codex' ? 'AGENTS.md' : 'GEMINI.md'
    const add = (folder: string, content: string) => {
      a.section({ file: join(folder, fileName), content, origin, kind: 'rule', scope: global ? 'private' : 'shared' })
    }
    const inline = (dir: string) => add(dir, rebase(expanded, source, join(dir, fileName), root))
    if (!patterns.length || patterns.some(pattern => ['**', '**/*', '/**', '/**/*'].includes(pattern))) {
      inline(targetRoot)
      continue
    }
    const conditional: string[] = []
    for (const pattern of patterns) {
      const match = /^\/?([^*?{}[\]]+)\/\*\*(?:\/\*)?$/.exec(pattern)
      const child = match && !global ? resolve(base, match[1]!) : ''
      if (child && inside(base, child) && a.safe(child) && !a.ignored(child)
        && lstatSync(child, { throwIfNoEntry: false })?.isDirectory()) {
        inline(child)
      } else conditional.push(pattern)
    }
    if (conditional.length) {
      // The target has directory-level precedence, not file-level triggers. Keep the scoped text
      // out of the unconditional body. The original frontmatter remains in an inert reference.
      const guide = join(targetRoot, global ? 'byeclaude-rules' : '.agents/guidance', id + '-' + hash(raw).slice(0, 12) + '.md')
      const doc = rebase(raw, source, guide, root)
      if (!a.existing(guide)?.equals(Buffer.from(doc)) && !a.add(guide, doc, 'rule-reference', global ? 0o600 : 0o644)
        && !a.changes.has(canonical(guide))) {
        a.draft('conditions', origin, raw)
        a.warn('A scoped reference was inaccessible. Review the private draft.')
        continue
      }
      const globs = conditional.map(s => '\x60' + s + '\x60').join(', ')
      add(targetRoot, 'Read [scoped guidance](<' + portable(relative(targetRoot, guide)) + '>) only for paths matching ' + globs + '.')
      a.warn('File-specific rules use conditional references. Codex and Gemini do not enforce Claude path triggers.')
    }
  }
  if (changed) a.ruleChanges.add(origin)
}

function settings(a: Assets, base: string, global: boolean) {
  const blocked = new Set<string>()
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = join(base, name)
    const bytes = a.existing(file)
    if (!bytes) continue
    try {
      const source = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
      if (source?.skillOverrides && typeof source.skillOverrides === 'object') {
        for (const [name, value] of Object.entries(source.skillOverrides)) {
          if (value !== 'on') blocked.add(name)
        }
      }
      if (Array.isArray(source?.permissions?.deny)) {
        for (const name of source.permissions.deny) {
          if (typeof name !== 'string') continue
          if (name === 'Skill' || name === 'Skill(*)') blocked.add('*')
          else if (name.startsWith('Skill(')) blocked.add(name.slice(6).split(/[ :)]/)[0]!)
        }
      }
      if (typeof source?.autoMemoryDirectory === 'string') {
        const dir = source.autoMemoryDirectory
        const target = /^~[\\/]/.test(dir) ? resolve(a.homes.home, dir.slice(2)) : isAbsolute(dir) ? resolve(dir) : ''
        const root = global ? a.homes.home : a.homes.project
        if (target && inside(root, target) && relative(root, target)
          && !relative(root, target).split(sep).some(s => excluded.test(s) || s.startsWith('.'))
          && a.safe(target) && canonical(target) !== canonical(a.homes.project)) {
          memory(a, target, 'custom-' + hash(canonical(target)).slice(0, 16))
        } else a.warn('A custom memory directory requires separate approval. No external files were scanned.')
      }
    } catch {
      a.warn('Unreadable Claude settings. Skills require private review until activation policy is known.')
      blocked.add('*')
    }
  }
  return blocked
}

function scanScope(a: Assets, scope: Scope, inherited: Set<string>) {
  const { base, global } = scope
  const config = global ? a.homes.claude : join(base, '.claude')
  if (!global) {
    rule(a, scope, join(base, 'CLAUDE.md'))
    rule(a, scope, join(base, 'CLAUDE.local.md'), true)
  }
  rule(a, scope, join(config, 'CLAUDE.md'))
  rule(a, scope, join(config, 'CLAUDE.local.md'), true)
  function visit(dir: string) {
    for (const entry of a.entries(dir)) {
      if (entry.isSymbolicLink() || unsafeLeaf(entry.name)) {
        a.warn('Linked or unsafe rule paths were skipped.')
        continue
      }
      if (excluded.test(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') rule(a, scope, path, /\.local\.md$/i.test(entry.name))
    }
  }
  visit(join(config, 'rules'))
  const disabled = new Set([...inherited, ...settings(a, config, global)])
  skills(a, base, global, disabled)
  return disabled
}

export function planAssets(homes: Homes, targets: readonly Target[]): AssetPlan {
  if (!targets.length) return { changes: [], warnings: [], stats: { rules: 0, skills: 0, commands: 0, memoryChars: 0 } }
  const a = new Assets(homes, targets)
  const globalBlocks = scanScope(a, { base: homes.claude, global: true }, new Set())
  const reserved = [homes.claude, homes.codex, homes.gemini, homes.cursor, homes.agents, homes.state].map(canonical)
  function walk(dir: string, blocked: Set<string>) {
    if (reserved.includes(canonical(dir)) || !a.safe(dir)) return
    const entries = a.entries(dir)
    if (dir !== homes.project && entries.some(e => e.name === '.git')) return
    const next = entries.some(ent => /^(?:\.claude|CLAUDE(?:\.local)?\.md)$/i.test(ent.name))
      ? scanScope(a, { base: dir, global: false }, blocked) : blocked
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || excluded.test(entry.name) || entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (!a.ignored(path)) walk(path, next)
    }
  }
  if (canonical(homes.project) === canonical(homes.home) || dirname(homes.project) === homes.project) {
    a.warn('Choose a repository directory to include project assets. Home and volume root were not traversed.')
  } else walk(homes.project, globalBlocks)

  const projects = join(homes.claude, 'projects')
  for (const entry of a.entries(projects)) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || unsafeLeaf(entry.name)) continue
    memory(a, join(projects, entry.name, 'memory'), entry.name)
  }
  if (a.privateDrafts.size) {
    const content = ['# Private review', '', 'Inspect these files before manually activating them. They were not installed.',
      '', ...[...a.privateDrafts].sort().map(path => '- [' + path + '](<' + path + '>)'), ''].join('\n')
    a.add(join(a.privateBase, 'review-' + hash(content).slice(0, 16) + '.md'), content, 'asset-review')
  }
  a.flush()
  return { changes: [...a.changes.values()], warnings: [...a.warnings], stats: a.stats }
}
