import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

if (existsSync('.git') && !process.env.CI) {
  const current = execFileSync('git', ['config', '--get-regexp', '^core\\.(hookspath|repositoryformatversion)$'], {encoding: 'utf8'})
  if (!/^core\.hookspath /m.test(current)) {
    execFileSync('git', ['config', '--local', 'core.hooksPath', '.githooks'])
  }
}
