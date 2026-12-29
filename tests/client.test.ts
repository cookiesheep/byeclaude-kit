import { describe, it, expect } from 'vitest'
import { writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { codexVersion, resolveCodexBinary, verifyNativeCopies, verifyVisible } from '../packages/core/src/codex-client.js'
import { digest, toNativeRollout } from '../packages/bridge/src/native.js'
import { branches, encode } from './protocol-samples.js'

describe('readback guards', () => {
  it('never accepts zero rounds, an empty turn or different visible history', () => {
    expect(() => verifyVisible('', [], 0)).toThrow(/Incomplete/)
    expect(() => verifyVisible('', [{}], 1)).toThrow(/empty/)
    expect(() => verifyVisible('', [{ items: [{ type: 'agentMessage', text: 'bad' }] }], 1)).toThrow(/Incomplete/)
    expect(() => resolveCodexBinary('./missing')).toThrow()
  })
  if (process.env.CODEX_BIN) it('resumes a post-write native copy without modifying original bytes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bridge-session-'))
    try {
      const exe = resolveCodexBinary()
      const cliVersion = codexVersion(exe)
      const data = toNativeRollout(encode(branches), { cwd: dir, cliVersion })
      const file = join(dir, 'original.jsonl')
      writeFileSync(file, data.body)
      const hash = digest(data.body)
      const ok = await verifyNativeCopies(exe, [{ path: file, id: data.id, hash, cwd: dir, expected: data.turns,
        relativePath: data.relativePath }], async home => readdirSync(home).some(f => /^state_\d+\.sqlite$/.test(f)))
      expect(ok).toBe(true)
    } finally { rmSync(dir, { force: true, recursive: true }) }
  }, 90000)
})
