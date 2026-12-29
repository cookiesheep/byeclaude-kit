import { crc32, deflateSync } from 'node:zlib'
import { cardHeight, cardWidth, inks, receiptLayout, type ReceiptCounts, type ReceiptMode } from './receipt.js'
import type { Point } from './receipt-font.js'

const width = cardWidth * 3
const height = cardHeight * 3
// Four subpixels per output pixel, stored as ink indices to bound temporary memory.
const scale = 6
const stride = width * 2

function rasterize(counts: ReceiptCounts, mode: ReceiptMode): Uint8Array {
  const paths = receiptLayout(counts, mode)
  const pixels = new Uint8Array(stride * height * 2)

  function span(color: number, y: number, left: number, right: number) {
    const start = Math.max(0, Math.ceil(left - 0.5))
    const end = Math.min(stride, Math.ceil(right - 0.5))
    if (start < end) pixels.fill(color, y * stride + start, y * stride + end)
  }

  function polygon(color: number, points: Point[]) {
    const ys = points.map(([, y]) => y)
    const first = Math.max(0, Math.ceil(Math.min(...ys) - 0.5))
    const end = Math.min(height * 2, Math.ceil(Math.max(...ys) - 0.5))
    const cuts: number[] = []
    for (let y = first; y < end; y++) {
      const center = y + 0.5
      cuts.length = 0
      let [ax, ay] = points[points.length - 1]!
      for (const [bx, by] of points) {
        if ((ay > center) !== (by > center)) {
          cuts.push(ax + (center - ay) * (bx - ax) / (by - ay))
        }
        ax = bx
        ay = by
      }
      cuts.sort((a, b) => a - b)
      for (let j = 1; j < cuts.length; j += 2) span(color, y, cuts[j - 1]!, cuts[j]!)
    }
  }

  for (const path of paths) {
    const color = inks.indexOf(path.ink)
    const points: Point[] = path.points.map(([x, y]) => [x * scale, y * scale])
    if (path.width === 0) {
      polygon(color, points)
      continue
    }
    // A pen stroke is a strip between consecutive points with circular caps and joins.
    const radius = path.width * scale / 2
    let [ax, ay] = points[0]!
    for (const [bx, by] of points) {
      const length = Math.hypot(bx - ax, by - ay)
      if (length) {
        const px = (by - ay) / length * radius
        const py = (ax - bx) / length * radius
        polygon(color, [[ax + px, ay + py], [ax - px, ay - py], [bx - px, by - py], [bx + px, by + py]])
      }
      const first = Math.max(0, Math.ceil(by - radius - 0.5))
      const end = Math.min(height * 2, Math.ceil(by + radius - 0.5))
      for (let y = first; y < end; y++) {
        const half = Math.sqrt(Math.max(0, radius ** 2 - (y + 0.5 - by) ** 2))
        span(color, y, bx - half, bx + half)
      }
      ax = bx
      ay = by
    }
  }
  return pixels
}

function scanlines(pixels: Uint8Array): Buffer {
  const channels = [1, 3, 5].map(i => inks.map(ink => Number.parseInt(ink.slice(i, i + 2), 16)))
  const raw = Buffer.alloc((width * 3 + 1) * height)
  let offset = 0
  for (let y = 0; y < height; y++) {
    offset++ // PNG filter type 0
    for (let x = 0; x < width; x++) {
      const p = (y * stride + x) * 2
      const a = pixels[p]!
      const b = pixels[p + 1]!
      const c = pixels[p + stride]!
      const d = pixels[p + stride + 1]!
      for (const rgb of channels) {
        raw[offset++] = (rgb[a]! + rgb[b]! + rgb[c]! + rgb[d]! + 2) >> 2
      }
    }
  }
  return raw
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}

/** Deterministic truecolor PNG. No timestamp, comment, EXIF or identifier chunks. */
export function receiptPng(counts: ReceiptCounts, mode: ReceiptMode = 'checked'): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const compressed = deflateSync(scanlines(rasterize(counts, mode)), { level: 7 })
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
