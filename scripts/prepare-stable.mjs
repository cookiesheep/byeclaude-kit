// One local RC → npm transition. No Git, build, login, network or publish commands.
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { normalize, relative } from 'node:path'

const rc = '0.1.0-rc.2'
const stable = '0.1.0'
const args = process.argv.slice(2)
if (args.length && (args.length !== 1 || args[0] !== '--check')) {
  throw Error('Usage: npm run release:stable [-- --check]')
}

const root = realpathSync('.')
const changes = []
function read(file) {
  const info = lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || relative(root,realpathSync(file)) !== normalize(file)) {
    throw Error('Expected a regular file inside the checkout: ' + file)
  }
  return readFileSync(file,'utf8')
}
function plan(file, before, after) {
  if (before !== after) changes.push({file,before,after})
}
function replace(file,before,after) {
  if (read(file) !== before) throw Error('Concurrent edit in ' + file)
  const temp = file + '.' + process.pid + '.tmp'
  const fd = openSync(temp,'wx',lstatSync(file).mode)
  try {
    try { writeFileSync(fd,after) } finally { closeSync(fd) }
    renameSync(temp,file)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

// Only touch the workspace versions. Preserve dependency data, even if a dependency has the same version.
const lockFile = 'package-lock.json'
const originalLock = read(lockFile)
const lock = JSON.parse(originalLock)
const version = lock.version
if (lock.name !== 'byeclaude-workspace' || ![rc,stable].includes(version)) throw Error('Unexpected package-lock.json')
const json = value => JSON.stringify(value,null,2) + '\n'
const workspaces = ['','apps/api','apps/observatory','packages/bridge','packages/cli','packages/core','packages/shield']
for (const dir of workspaces) {
  const file = dir ? dir + '/package.json' : 'package.json'
  const before = read(file)
  const pkg = JSON.parse(before)
  const entry = lock.packages[dir]
  if (pkg.version !== version || entry?.version !== version || pkg.name !== entry.name ||
      (dir === 'packages/cli' ? pkg.name !== 'byeclaude-kit' || pkg.private : !pkg.private)) {
    throw Error('Inconsistent workspace or lock entry: ' + file)
  }
  pkg.version = entry.version = stable
  plan(file,before,json(pkg))
}
lock.version = stable
plan(lockFile,originalLock,json(lock))

// Require each known source phrase, or its replacement on a repeat run. Preserve unrelated prose.
function rewrite(file, edits) {
  const before = read(file)
  let after = before
  for (const [from,to] of edits) {
    const expected = version === rc ? from : to
    if (!after.includes(expected)) throw Error('Review changed release text in ' + file)
    if (version === rc) after = after.replaceAll(from,to)
  }
  if (after.includes(rc) || after.includes('/release/rc.2')) throw Error('Stale release text in ' + file)
  plan(file,before,after)
}

const runner = 'npx --yes --ignore-scripts https://codeload.github.com/cookiesheep/byeclaude-kit/tar.gz/v' + rc
const command = 'npx byeclaude-kit'
const npmLink = '[byeclaude-kit](https://www.npmjs.com/package/byeclaude-kit)'
const install = [
  'git clone --branch v' + rc + ' --depth 1 https://github.com/cookiesheep/byeclaude-kit.git',
  'cd byeclaude-kit','npm ci --ignore-scripts','npm run build:cli',
  'npm install --global --ignore-scripts --install-links ./packages/cli',
].join('\n')
const shared = [
  ['\n' + runner + '\n','\n' + command + '\n'],
  [install,'npm install -g byeclaude-kit'],
  ['output/release/rc.2','output/release/' + stable],
]
rewrite('README.md',[
  ...shared,
  ['Run the **RC wizard** in your project with npm and Node.js 22.13+ LTS or 24+. Save `npx byeclaude-kit` for the official npm release.',
    'Run ' + npmLink + ' in your project with npm and Node.js 22.13+ LTS or 24+.'],
  ['The wizard runs once from the GitHub tag. Review the files','Review the files'],
  ['[install the RC](#install-the-rc)','[install the CLI](#install-globally)'],
  ['## Install the RC','## Install globally'],
  ['**The RC is distributed via GitHub.** For both permanent commands, build the pinned tag in a separate directory with Node.js `^22.13.0 || >=24.0.0`.',
    'Install both commands with npm and Node.js `^22.13.0 || >=24.0.0`.'],
  ['Expect `' + rc + '`.','To pin this release, use `npm install -g byeclaude-kit@' + stable + '`.'],
  ['Switch back to your project and run','In your project, run'],
  // The npm package may be published before a matching GitHub tag exists.
  ['byeclaude-kit/v' + rc + '/','byeclaude-kit/main/'],
  ['byeclaude-kit/blob/v' + rc + '/','byeclaude-kit/blob/main/'],
])
rewrite('README.zh-CN.md',[
  ...shared,
  ['在项目目录用 npm 和 Node.js 22.13+ LTS 或 24+ 运行**候选版向导**。`npx byeclaude-kit` 留到正式发布 npm 后使用。',
    '在项目目录用 npm 和 Node.js 22.13+ LTS 或 24+ 运行 ' + npmLink + '。'],
  ['向导从 GitHub 指定标签临时运行，原始对话留在原处。核对文件清单后再输入 `yes`。','核对文件清单后再输入 `yes`。原始对话留在原处。'],
  ['[安装候选版](#安装候选版)','[全局安装 CLI](#全局安装)'],
  ['## 安装候选版','## 全局安装'],
  ['**候选版通过 GitHub 分发。** 要长期使用两个命令，请在项目外另选一个目录，用 Git 拉取指定标签并构建。需要 Node.js `^22.13.0 || >=24.0.0`。',
    '使用 npm 和 Node.js `^22.13.0 || >=24.0.0` 全局安装两个命令。'],
  ['预期版本为 `' + rc + '`。','如需固定此版本，请运行 `npm install -g byeclaude-kit@' + stable + '`。'],
  ['切回自己的项目目录，直接运行','在自己的项目目录直接运行'],
])
rewrite('packages/core/src/version.ts',[["export const VERSION = '" + rc + "'","export const VERSION = '" + stable + "'"]])
rewrite('apps/observatory/src/evidence.ts',[[runner,command],['href="${source}/tree/v' + rc + '"','href="${source}"']])
rewrite('docs/migration.md',[['`v' + rc + '`','`v' + stable + '`']])
rewrite('scripts/receipt-example.mjs',[['output/release/rc.2','output/release/' + stable]])

// Validate the complete plan before writing. Restore earlier files on a failed write.
if (!args.length) {
  const written = []
  try {
    for (const change of changes) {
      replace(change.file,change.before,change.after)
      written.push(change)
    }
  } catch (error) {
    const failures = []
    for (const {file,before,after} of written.reverse()) {
      try { replace(file,after,before) } catch { failures.push(file) }
    }
    if (failures.length) throw Error('Check these files after an incomplete rollback: ' + failures.join(', '),{cause:error})
    throw error
  }
}
console.log((args.length ? 'Preview' : 'Prepared') + ' · byeclaude-kit@' + stable + ' · ' + changes.length + ' files · local only')
for (const {file} of changes) console.log('  ' + file)
