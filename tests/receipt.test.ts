import { crc32, inflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import {
  cardHeight, cardWidth, receiptLayout, receiptSvg, receiptText, shareCopy, type ReceiptCounts,
} from '../packages/cli/src/receipt.js'
import { receiptPng } from '../packages/cli/src/receipt-png.js'

const synthetic: ReceiptCounts = {
  sessions: 67, skills: 41, mcp: 13, memoryChars: 2345678, coveredLines: 9001,
}
const extraFields = {
  ...synthetic,
  project: '<script>privateName</script>',
  email: 'privateName',
  get id(): never { throw Error('private field was accessed') },
  toJSON(): never { throw Error('the complete record was serialized') },
}
const large = {
  sessions: Number.MAX_SAFE_INTEGER, skills: Number.MAX_SAFE_INTEGER, mcp: Number.MAX_SAFE_INTEGER,
  memoryChars: Number.MAX_SAFE_INTEGER, coveredLines: Number.MAX_SAFE_INTEGER,
}

it('uses only the five approved counts in every text and image format', () => {
  expect(receiptSvg(extraFields)).toEqual(receiptSvg(synthetic))
  expect(receiptText(extraFields)).toEqual(receiptText(synthetic))
  expect(shareCopy(extraFields)).toEqual(shareCopy(synthetic))
  expect(receiptPng(extraFields).equals(receiptPng(synthetic))).toBe(true)
})

it('distinguishes a manual preview from locally committed counts in both printable formats', () => {
  expect(receiptText(synthetic)).toContain('CONTEXT KEPT. ZERO LOCK-IN.')
  const preview = receiptSvg(extraFields,'preview')
  expect(preview).toContain('Manually entered counts')
  expect(preview).toContain('CONTEXT KEPT. ZERO LOCK-IN.')
  expect(preview.split('</desc>')[1] !== receiptSvg(synthetic).split('</desc>')[1]).toBe(true)
  const png = receiptPng(extraFields,'preview')
  expect(png.equals(receiptPng(synthetic,'preview'))).toBe(true)
  expect(png.equals(receiptPng(synthetic))).toBe(false)
})

it('takes one snapshot for the accessible description and visible SVG paths', () => {
  let sessions = synthetic.sessions
  const changing = { ...synthetic, get sessions() { return sessions++ } }
  expect(receiptSvg(changing) === receiptSvg(synthetic)).toBe(true)
  expect(sessions).toBe(synthetic.sessions + 1)
})

it('keeps the decorative barcode and check mark independent of the counts', () => {
  const staticArt = (counts: ReceiptCounts) => receiptLayout(counts)
    .filter(path => path.points.every(([, y]) => y < 410 || y > 820))
  expect(staticArt(large)).toEqual(staticArt(synthetic))
})

it('draws bilingual vector outlines without browser fonts, embeds, links or scripts', () => {
  const svg = receiptSvg(synthetic)
  expect(svg).toContain('分手交割单')
  expect(svg).toContain('<path ')
  expect(svg).not.toMatch(/<text|href|<image|<script|font-|<foreignObject|NaN|undefined/)
  for (const number of ['67', '41', '13', '2,345,678', '9,001']) {
    expect(svg.split('</desc>')[0]).toContain(number)
  }
  for (const key of Object.keys(synthetic)) {
    const changed = receiptSvg({ ...synthetic, [key]: 0 })
    expect(changed.split('</desc>')[1] !== svg.split('</desc>')[1]).toBe(true)
  }
})

it('fits all counts, including zero and the largest supported value, without locale-dependent spacing', () => {
  for (const values of [synthetic, large, { sessions: 0, skills: 0, mcp: 0, memoryChars: 0, coveredLines: 0 }]) {
    const widths = receiptText(values).split('\n').map(line => line.replace(/[\u4e00-\u9fff]/g, '**').length)
    expect(new Set(widths).size).toEqual(1)
    expect(receiptLayout(values).every(path => path.points.every(([x, y]) =>
      x >= 0 && x <= cardWidth && y >= 0 && y <= cardHeight))).toEqual(true)
  }
  expect(receiptText(large).match(/9,007,199,254,740,991/g)).toHaveLength(5)
  expect(shareCopy(large).X!.length).toBeLessThanOrEqual(280)
})

it('offers four copy-ready summaries without a post, account identity or project details', () => {
  const copy = shareCopy(synthetic)
  expect(Object.keys(copy)).toEqual(['X', '小红书', 'V2EX', 'HN'])
  for (const text of Object.values(copy)) {
    expect(text).toContain('byeclaude-kit')
    for (const number of ['67', '41', '13', '2,345,678', '9,001']) expect(text).toContain(number)
    expect(text).not.toMatch(/https?:|privateName/)
  }
})

it.each([NaN, Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, '42', null, undefined])(
  'rejects an unsafe or invalid aggregate (%s) before formatting or drawing',
  invalid => {
    const invalidCounts = { ...synthetic, mcp: invalid } as ReceiptCounts
    for (const render of [receiptText, shareCopy, receiptSvg, receiptPng]) {
      expect(() => render(invalidCounts)).toThrow(/Invalid receipt count for mcp/)
    }
  },
)

it('writes a complete 3x truecolor PNG with valid CRCs, a printed seal and no metadata chunks', () => {
  const png = receiptPng(synthetic)
  expect(png.subarray(0, 8).toString('hex')).toEqual('89504e470d0a1a0a')
  const chunks: string[] = []
  let offset = 8
  while (offset < png.length) {
    const size = png.readUInt32BE(offset)
    const kind = png.toString('ascii', offset + 4, offset + 8)
    const payload = png.subarray(offset + 8, offset + 8 + size)
    expect(crc32(png.subarray(offset + 4, offset + 8 + size))).toEqual(png.readUInt32BE(offset + 8 + size))
    chunks.push(kind)
    if (kind === 'IHDR') {
      expect(payload.readUInt32BE(0)).toBe(cardWidth * 3)
      expect(payload.readUInt32BE(4)).toBe(cardHeight * 3)
      expect([...payload.subarray(8)]).toEqual([8, 2, 0, 0, 0])
    }
    if (kind === 'IDAT') {
      const raw = inflateSync(payload)
      expect(raw.length).toBe((cardWidth * 3 * 3 + 1) * cardHeight * 3)
      expect(raw.includes(Buffer.from('e94820'.repeat(10), 'hex'))).toBe(true)
      expect(raw.includes(Buffer.from('171816'.repeat(10), 'hex'))).toBe(true)
    }
    offset += size + 12
  }
  expect(chunks).toEqual(['IHDR', 'IDAT', 'IEND'])
  expect(offset).toBe(png.length)
})
