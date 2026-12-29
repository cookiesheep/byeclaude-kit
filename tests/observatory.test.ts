import { expect, it } from 'vitest'
import { onRequest } from '../apps/observatory/functions/v1/[[route]].js'
import { validateSummary, type Summary } from '../apps/observatory/src/dashboard.js'
import { receiptSvg } from '../packages/cli/src/receipt.js'

it('passes just the protocol headers through the Pages binding', async () => {
  const request = new Request('https://site.example/v1/blocks', {
    method: 'POST', body: '{}', headers: {
      origin: 'https://site.example', 'sec-fetch-site': 'same-origin',
      cookie: 'test=1', authorization: 'fixture', 'x-forwarded-for': '192.0.2.25',
      'cf-connecting-ip': '192.0.2.10', 'x-byeclaude-signature': 'sig', 'content-type': 'application/json',
    },
  })
  const response = await onRequest({ request, env: { OBSERVATORY_API: {
    async fetch(forwarded) {
      expect(forwarded.url).toBe(request.url)
      expect(forwarded.redirect).toBe('manual')
      expect(await forwarded.text()).toBe('{}')
      for (const field of ['cookie','authorization','x-forwarded-for']) expect(forwarded.headers.has(field)).toBe(false)
      for (const field of ['origin','sec-fetch-site','cf-connecting-ip','x-byeclaude-signature','content-type']) {
        expect(forwarded.headers.get(field)).toBe(request.headers.get(field))
      }
      return new Response(null, { status: 202 })
    },
  } } })
  expect(response.status).toBe(202)
})

it('keeps the absence of a Pages binding distinct from zero reports', async () => {
  const response = await onRequest({ request: new Request('https://site.example/v1/summary'), env: { OBSERVATORY_API: undefined! } })
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ error: 'Service unavailable' })
})

it('labels manual receipts and omits all extra fields in both renderings', () => {
  const counts = { skills: 1, sessions: 2, mcp: 4, memoryChars: 5, coveredLines: 0, title: 'private-payload' }
  const manual = receiptSvg(counts, 'preview')
  const checked = receiptSvg(counts)
  expect(manual).toContain('Manually entered counts')
  expect(checked).not.toContain('Manually entered counts')
  expect(manual.slice(manual.indexOf('<path'))).not.toBe(checked.slice(checked.indexOf('<path')))
  expect(manual + checked).not.toContain(counts.title)
})

const empty: Summary = {
  github: { repositories: 0, stars: 0, lastScan: null, languages: [], latest: [], incomplete: true },
  reports: { batches: 0, sessions: 0, skills: 0 }, blocks: { count: 0 }, asOf: '2026-01-02T03:04:05Z',
}
it('accepts real zero tallies in an unseeded installation', () => {
  expect(validateSummary(empty)).toEqual(empty)
})
it.each([
  { asOf: 'broken' }, { blocks: { count: -2 } }, { reports: { ...empty.reports, skills: '9' } },
  { github: { ...empty.github, languages: [{ language: 'Rust', count: '1' }] } },
  { github: { ...empty.github, latest: [{ repo: 'invalid' }] } },
])('rejects invalid responses before updating the last good snapshot %#', invalid => {
  expect(() => validateSummary({ ...empty, ...invalid } as Summary)).toThrow()
})
