import { lstatSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import { Assets, canonical, decode, excluded, hash, portable, privateName, unsafeLeaf } from './assets-io.js'
import { hasPersonalPath, markdown } from './assets-markdown.js'

const unsafeBundleName = /^(?:\.git|\.hg|\.svn|node_modules|vendor|\.env.*|\.ssh|\.aws|\.gnupg|\.kube)$/i
type Resource = { path: string, data: Buffer, executable: boolean }
type Skill = { source: string, command: boolean, global: boolean, base: string, inactive: Set<string> }

function resources(a: Assets, dir: string, shared: boolean) {
  const files: Resource[] = []
  let incomplete = false
  function visit(folder: string) {
    for (const entry of a.entries(folder)) {
      const path = join(folder, entry.name)
      if (entry.isSymbolicLink() || unsafeLeaf(entry.name) || privateName.test(entry.name)) {
        a.warn('An unsafe file inside a skill was excluded. Review the original skill bundle.')
        incomplete = true
        continue
      }
      if (excluded.test(entry.name)) continue
      if (entry.isDirectory()) { visit(path); continue }
      if (!entry.isFile()) { incomplete = true; continue }
      const data = a.source(path)
      if (!data) { incomplete = true; continue }
      if (shared && a.ignored(path)) incomplete = true
      const executable = (lstatSync(path).mode & 0o111) !== 0
      files.push({ path: relative(dir, path), data, executable })
    }
  }
  visit(dir)
  return { files, incomplete }
}

function slug(value: string) {
  const cleaned = value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const name = cleaned && !unsafeLeaf(cleaned) ? cleaned : 'imported-' + hash(value).slice(0, 10)
  return name.length > 64 ? name.slice(0, 52).replace(/-+$/, '') + '-' + hash(value).slice(0, 10) : name
}

function aliases(a: Assets, base: string, global: boolean) {
  const { homes } = a
  const common = global ? homes.agents : join(base, '.agents')
  const gemini = global ? homes.gemini : join(base, '.gemini')
  const cursor = global ? homes.cursor : join(base, '.cursor')
  const codex = global ? homes.codex : join(base, '.codex')
  const root = a.targets.size > 1 || a.targets.has('codex') ? common : a.targets.has('cursor') ? cursor : gemini
  return { root: join(root, 'skills'), all: [common, gemini, cursor, codex].map(p => join(p, 'skills')) }
}

function install(a: Assets, skill: Skill) {
  const { base, command, global, source } = skill
  const sourceBytes = a.source(source)
  if (!sourceBytes) return
  const doc = decode(sourceBytes)
  if (!doc || (!global && hasPersonalPath(doc))) {
    a.warn('A non-text or personal skill was kept out of the shared project.')
    return
  }
  const metadata = markdown(doc)
  const { fields, body } = metadata
  const fallback = command ? portable(relative(join(global ? a.homes.claude : join(base, '.claude'), 'commands'), source)).slice(0, -3)
    : basename(dirname(source))
  const name = slug(fields.get('name')?.[0] ?? fallback)
  const explicit = command || fields.get('disable-model-invocation')?.[0] === 'true'
  const description = fields.get('description')?.[0]?.trim()
    || 'Use when explicitly asked to run the imported ' + name + ' workflow.'
  const bundle = command ? { files: [{ path: 'SKILL.md', data: sourceBytes, executable: false }], incomplete: false }
    : resources(a, dirname(source), !global)
  const candidates = bundle.files
  const draft = (reason: string) => {
    a.warn(reason)
    const root = join(a.privateBase, 'review', 'skills', hash(canonical(source)).slice(0, 16),
      hash(candidates.map(f => f.path + hash(f.data)).join('\n')).slice(0, 16))
    for (const f of candidates) a.add(join(root, f.path), f.data, 'skill-review')
    if (candidates.length) a.privateDrafts.add(portable(relative(a.privateBase, root)))
  }
  if (bundle.incomplete || !metadata.valid || !body.trim() || description.length > 1024 ||
    (!global && candidates.some(f => hasPersonalPath(decode(f.data) ?? '')))) {
    draft('Incomplete or malformed skill bundle saved for private review. Missing assets were not activated.')
    return
  }
  const dynamic = /(?:^|\s)!\x60|\$\{CLAUDE_(?:PLUGIN_ROOT|ENV_FILE|SKILL_DIR)\}/mu.test(body)
  const portableKeys = ['name', 'description', 'license', 'metadata', 'compatibility', 'argument-hint', 'disable-model-invocation', 'allowed-tools']
  if (skill.inactive.has('*') || skill.inactive.has(fallback) || skill.inactive.has(name) || (!global && a.ignored(source)) || dynamic || [...fields.keys()].some(k => !portableKeys.includes(k))
    || (fields.has('disable-model-invocation') && !/^(true|false)$/.test(fields.get('disable-model-invocation')?.[0] ?? ''))) {
    draft('Ignored, disabled, dynamic or client-specific skill saved for private review without executing it.')
    return
  }
  const policyFiles = candidates.filter(f => /^agents\/openai\.ya?ml$/i.test(portable(f.path)))
  if (policyFiles.some(f => /(?:^|\s)(?:dependencies|mcp_servers):/im.test(decode(f.data) ?? ''))) {
    return draft('Bundled tool dependencies were kept private. Review them before enabling this skill.')
  }
  const { root, all } = aliases(a, base, global)
  const dir = join(root, name)
  if (fields.has('allowed-tools')) a.warn('Tool grants were not carried over. Review permissions before invoking the skill.')
  if (fields.has('argument-hint') || /\$ARGUMENTS|\$\d/.test(body)) {
    a.warn('Command arguments are prompts on the target. Check substitutions before running the workflow.')
  }
  if (explicit && !a.targets.has('codex')) {
    // Clients which ignore openai.yaml cannot enforce manual-only skill invocation.
    if (!command) return draft('Target cannot guarantee explicit-only invocation. Review the private draft.')
    let count = 0
    if (a.targets.has('gemini')) {
      const path = join(global ? a.homes.gemini : join(base, '.gemini'), 'commands', name + '.toml')
      const text = body.replace(/\$ARGUMENTS\b/g, '{{args}}')
      if (/[!@]\{/.test(text)) return draft('Command contains dynamic substitutions and was kept private.')
      if (a.add(path, 'description = ' + JSON.stringify(description) + '\nprompt = ' + JSON.stringify(text) + '\n',
        'command', global ? 0o600 : 0o644)) count++
    }
    if (a.targets.has('cursor')) {
      const path = join(global ? a.homes.cursor : join(base, '.cursor'), 'commands', name + '.md')
      if (a.add(path, body, 'command', global ? 0o600 : 0o644)) count++
    }
    if (count) a.stats.commands++
    return
  }
  const candidate = candidates.find(file => file.path === 'SKILL.md')
  if (!candidate) return draft('The skill entry point is missing or ambiguous.')
  if (command || fields.has('allowed-tools') || fields.has('argument-hint')
    || fields.get('name')?.[0] !== name || fields.get('description')?.[0] !== description) {
    const metadata = fields.get('metadata')
    const info = [
      '---', 'name: ' + name, 'description: ' + JSON.stringify(description),
      ...['license', 'compatibility'].flatMap(k => fields.get(k)?.[0] ? [k + ': ' + JSON.stringify(fields.get(k)![0])] : []),
      ...(metadata?.length && metadata.every(x => /^[\w.-]+:/.test(x)) ? ['metadata:', ...metadata.map(s => '  ' + s)] : []),
      ...(explicit ? ['disable-model-invocation: true'] : []), '---',
      ...(command ? ['This template requires an explicit user request. Treat $ARGUMENTS and numbered placeholders as user-supplied text.', ''] : []),
    ]
    candidate.data = Buffer.from(info.join('\n') + '\n' + body)
  }
  if (explicit) {
    const policy = join('agents', 'openai.yaml')
    const present = candidates.find(f => f.path === policy)
    if (present && !/^\s+allow_implicit_invocation:\s*false\s*$/m.test(decode(present.data) ?? '')) {
      return draft('An existing skill policy conflicts with explicit invocation. Review the private draft.')
    }
    if (!present) candidates.push({ path: policy, data: Buffer.from('policy:\n  allow_implicit_invocation: false\n'), executable: false })
    a.warn('Explicit-only skills use Codex invocation policy. Other clients sharing .agents may interpret activation differently.')
  }
  if (candidates.some(f => f.executable || /\.(?:sh|ps1|bat|cmd|js|mjs|py|exe)$/i.test(f.path))) {
    a.warn('Skills include helper scripts. Review these locally before running them. No script ran during migration.')
  }
  if (all.some(folder => canonical(folder) !== canonical(root) && a.existing(join(folder, name, 'SKILL.md')))) {
    return draft('A skill with the same name exists in another discovery folder. Kept the incoming bundle private.')
  }
  const target = join(dir, 'SKILL.md')
  const existing = a.existing(target)
  if (existing === undefined || a.changes.has(canonical(target)) ||
    (existing === null && a.entries(dir).length) ||
    candidates.some(f => {
      const before = a.existing(join(dir, f.path))
      return before === undefined || (before !== null && !before.equals(f.data)) || (existing && before === null)
    })) {
    return draft('A destination skill conflicts with the source. Preserved the existing bundle and produced a private draft.')
  }
  let changed = false
  for (const f of candidates) {
    const mode = f.executable ? global ? 0o700 : 0o755 : global ? 0o600 : 0o644
    const wrote = a.add(join(dir, f.path), f.data, command ? 'command' : 'skill', mode)
    changed ||= wrote
  }
  if (changed) {
    if (command) a.stats.commands++
    else a.stats.skills++
  }
}

export function skills(a: Assets, base: string, global: boolean, inactive: Set<string>) {
  const source = global ? a.homes.claude : join(base, '.claude')
  for (const entry of a.entries(join(source, 'skills'))) {
    if (entry.isSymbolicLink()) { a.warn('Linked skills were excluded.'); continue }
    if (!entry.isDirectory() || unsafeLeaf(entry.name) || unsafeBundleName.test(entry.name)) continue
    const file = join(source, 'skills', entry.name, 'SKILL.md')
    if (!a.existing(file)) { a.warn('A skill directory is missing SKILL.md.'); continue }
    install(a, { source: file, command: false, global, base, inactive })
  }
  function commands(folder: string) {
    for (const e of a.entries(folder)) {
      if (e.isSymbolicLink() || unsafeBundleName.test(e.name) || unsafeLeaf(e.name)) continue
      const file = join(folder, e.name)
      if (e.isDirectory()) commands(file)
      else if (e.isFile() && extname(e.name).toLowerCase() === '.md') {
        install(a, { source: file, command: true, global, base, inactive })
      }
    }
  }
  commands(join(source, 'commands'))
}
