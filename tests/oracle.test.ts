import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  inspectConversation, loadAny, toClaudeJsonlLines, toCodexResponsesRequest,
  toCodexRolloutLines, toOpenaiChatRequest,
} from '../packages/bridge/src/conversion.js'
import { samples } from './protocol-samples.js'
import { available, probes, pythonSample, sid, stable } from './python-oracle.js'

const goldens: Record<string, Record<string, unknown>> = JSON.parse(readFileSync('tests/fixtures/oracle.json', 'utf8'))
if (!available && process.env.REQUIRE_ORACLE === '1') throw Error('Local reference missing')

describe.each(samples)('protocol $name', sample => {
  const expected = goldens[sample.name]!
  const conv = loadAny(sample.text, sample)
  const sessionId = sid
  const results = {
    inspect: () => inspectConversation(loadAny(sample.text, { allHistory: sample.allHistory })),
    'to-responses': () => toCodexResponsesRequest(conv, { sessionId }),
    lite: () => toCodexResponsesRequest(conv, { sessionId, lite: true }),
    'to-chat': () => toOpenaiChatRequest(conv),
    'to-claude': () => toClaudeJsonlLines(conv, { sessionId }),
    'to-rollout': () => toCodexRolloutLines(conv, { sessionId }),
  }
  it.each(probes)('matches the public %s golden', probe => {
    expect(stable(probe, results[probe]())).toStrictEqual(expected[probe])
  })
  if (available) it('reproduces all six reference outputs from Python', () => {
    expect(pythonSample(sample)).toStrictEqual(expected)
  })
})
