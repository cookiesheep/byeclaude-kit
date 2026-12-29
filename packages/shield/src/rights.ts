import { execFileSync } from 'node:child_process'
import { trustedGit } from '../../core/src/trusted-bin.js'
import { lstatSync } from 'node:fs'
import { join, relative } from 'node:path'
import { slashPath } from './walk.js'

/** Reports counts, never contributor names, mailboxes or git output. */
export function rightsCheck(project: string, scope: string) {
  const git = (...args: string[]) => execFileSync(trustedGit(project), [
    '--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=',
    '--literal-pathspecs', '-C', project, ...args,
  ], {
    stdio: 'pipe', windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' },
  })
  const claHint = ['CLA.md', 'CLA', '.github/CLA.md', 'CONTRIBUTOR_LICENSE_AGREEMENT.md']
    .some(file => lstatSync(join(project, file), { throwIfNoEntry: false })?.isFile())
  let shallow = false
  let gitHistory = false
  let contributors: number | null = null
  const warnings: string[] = []
  try {
    const target = slashPath(relative(project, scope)) || '.'
    shallow = git('rev-parse', '--is-shallow-repository').trim() === 'true'
    git('rev-parse', '--verify', 'HEAD')
    const log = git('shortlog', '-sne', '--group=author', '--group=trailer:co-authored-by', 'HEAD', '--', target)
    contributors = log.split(/\r?\n/).filter(row => row.trim()).length
    gitHistory = true
  } catch {
    warnings.push('No reliable Git history for this directory. Verify ownership manually.')
  }
  if (shallow) warnings.push('Shallow checkout. Contributor history is incomplete.')
  if (contributors !== null && contributors > 1) {
    warnings.push(claHint
      ? 'Several contributors and a possible CLA. Verify the grant covers relicensing before proceeding.'
      : 'Several contributors, no obvious CLA. Keep existing files under their original license and choose an independently owned --scope.')
  }
  return { contributors, claHint, shallow, gitHistory, warnings }
}
