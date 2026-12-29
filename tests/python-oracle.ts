import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const oracle = resolve('docs/jsonl_bridge.py')
export const available = existsSync(oracle)
export const sid = '5430a5d1-1f25-485b-846d-f49f23ef3075'
export const probes = ['inspect', 'to-responses', 'lite', 'to-chat', 'to-claude', 'to-rollout'] as const
export type Probe = (typeof probes)[number]
type RecordData = Record<string, unknown>

// Only values generated from the wall clock / uuid4 are normalized. Preserve chain topology.
export function stable(probe: Probe, data: unknown) {
  if (!Array.isArray(data)) return data
  const ids = new Map(data.map((r: RecordData, index) => [r.uuid, 'id' + index]))
  return data.map((row: RecordData, index) => {
    const out = structuredClone(row)
    if (!Number.isFinite(Date.parse(String(row.timestamp)))) throw Error('Invalid generated timestamp')
    out.timestamp = '<now>'
    if (probe === 'to-claude') {
      if (!row.uuid || ids.size !== data.length) throw Error('Missing or duplicate id')
      out.uuid = ids.get(row.uuid)
      out.parentUuid = row.parentUuid === null ? null : ids.get(row.parentUuid) ?? 'broken'
      const message = out.message as RecordData
      if (message.id) message.id = 'm' + index
    } else if (row.type === 'session_meta') {
      const meta = out.payload as RecordData
      if (meta.timestamp !== row.timestamp) throw Error('Mismatched metadata')
      meta.timestamp = '<now>'
    }
    return out
  })
}
export function pythonSample(sample: {text: string, allHistory?: boolean, dropDangling?: boolean}) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-reference-'))
  try {
    const file = join(dir, 'synthetic.jsonl')
    writeFileSync(file, sample.text, { mode: 0o600 })
    const output: Record<string, unknown> = {}
    for (const probe of probes) {
      const cmd = probe === 'lite' ? 'to-responses' : probe
      const args = ['-IB', '-X', 'utf8', oracle, cmd, file]
      if (sample.allHistory) args.push('--all-history')
      if (sample.dropDangling && cmd !== 'inspect') args.push('--drop-dangling')
      if (cmd !== 'inspect' && cmd !== 'to-chat') args.push('--session-id', sid)
      if (probe === 'lite') args.push('--lite')
      const result = execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), args, {
        cwd: dir, encoding: 'utf8', timeout: 15000, windowsHide: true,
      }).trim()
      output[probe] = stable(probe, ['to-claude','to-rollout'].includes(probe)
        ? result.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
        : JSON.parse(result))
    }
    return output
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
