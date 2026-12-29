import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { toOpenCode } from '../packages/bridge/src/opencode.js'
import { branches, encode } from './protocol-samples.js'

const sample = encode(branches)
for (const format of ['v1', 'v2'] as const) {
  it('exports native OpenCode ' + format + ' tool results, images, time and source-scoped IDs', () => {
    const opts = { cwd: process.cwd(), format, title: 'Project' }
    const data = toOpenCode(sample, opts)
    expect(data).toStrictEqual(toOpenCode(sample, opts))
    expect(data.info.id).toMatch(/^ses_[0-9a-f]{26}$/)
    expect(data.info.time.updated).toBe(Date.parse('2024-03-01T00:00:04Z'))
    expect(data.messages.length).toBe(5)
    const body = JSON.stringify(data)
    expect(body).toContain('image/gif')
    expect(body).toContain('retry')
    expect(body).toContain('finished')
    // Only Read consumes the special offset. Other tools retain all original input.
    expect(body.match(/"offset":1000000/g)).toHaveLength(1)
    expect(body).toMatch(/"Read".*?"input":\{"file_path":"fixture\.txt"\}/)
    expect(body).toMatch(/"Count".*?"offset":1000000/)
    expect(body).not.toContain('discarded')
    expect(body).not.toContain('example.org')
    expect(body).not.toContain('"role":"tool"')
    expect(toOpenCode(sample, { ...opts, cwd: join(opts.cwd, 'project') }).info.id).not.toBe(data.info.id)
    expect(() => toOpenCode('', opts)).toThrow()
  })

  const exe = process.env['OPENCODE_' + format.toUpperCase() + '_BIN']
  if (exe) it('imports and re-exports a session with the real ' + format + ' client', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bye-opencode-'))
    const data = toOpenCode(sample, { format, cwd: dir, title: 'Local fixture' })
    const file = join(dir, 'session.json')
    const invoke = (...args: string[]) => execFileSync(exe, format === 'v1' ? args : ['session', ...args, '--standalone'], {
      cwd: dir, env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        COMSPEC: process.env.COMSPEC, PATHEXT: process.env.PATHEXT,
        HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir, APPDATA: dir, LOCALAPPDATA: dir,
        XDG_CONFIG_HOME: join(dir, 'config'), XDG_DATA_HOME: join(dir, 'data'), XDG_CACHE_HOME: join(dir, 'cache'),
        XDG_STATE_HOME: join(dir, 'state'), XDG_RUNTIME_DIR: dir, OPENCODE_TEST_HOME: dir,
        OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
        HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1',
      },
      encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 30000,
    })
    try {
      writeFileSync(file, JSON.stringify(data))
      expect(invoke('import', file)).toContain(data.info.id)
      const output = invoke('export', data.info.id)
      expect(output).toContain('Local fixture')
      expect(output).toContain('first done')
      expect(output).toContain('second turn')
      expect(output).toContain('finished')
      expect(output).toContain('retry')
      expect(output).toContain('image/gif')
      expect(output).not.toContain('discarded')
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 75000)
}
