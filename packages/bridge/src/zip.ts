import { crc32, inflateRawSync } from 'node:zlib'

const MiB = 1024 * 1024

export interface ZipLimits {
  maxArchiveBytes: number
  maxEntries: number
  maxEntryBytes: number
  maxBytes: number
  maxRatio: number
}

export const zipDefaults: Readonly<ZipLimits> = Object.freeze({
  maxArchiveBytes: 384 * MiB,
  maxEntries: 16_384,
  maxEntryBytes: 320 * MiB,
  maxBytes: 512 * MiB,
  maxRatio: 500,
})

function check(valid: boolean, why = 'invalid structure'): asserts valid {
  if (!valid) throw new Error('Cannot read ZIP (' + why + ')')
}

function safeName(bytes: Buffer): string {
  let name: string
  try { name = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('Cannot read ZIP (invalid UTF-8 name)') }
  const path = name.normalize('NFKC')
  const segments = path.replace(/\/$/, '').split('/')
  check(bytes.length <= 4096 && !/[\0-\x1f\x7f\\:*?"<>|]/.test(path)
    && segments.every(s => s.length > 0 && !/[. ]$/.test(s)
      && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)), 'unsafe path')
  return name
}

// ZIP64 extra fields have no fixed offsets. Their order depends on which
// 32-bit fields carry a sentinel (also used by streaming ZIP writers).
function sizes(extra: Buffer, fields: number[]): number[] {
  if (!fields.includes(0xffffffff)) return fields
  for (let p = 0; p + 4 <= extra.length;) {
    const id = extra.readUInt16LE(p)
    const end = p + 4 + extra.readUInt16LE(p + 2)
    check(end <= extra.length)
    p += 4
    if (id === 1) return fields.map(value => {
      if (value !== 0xffffffff) return value
      check(p + 8 <= end)
      p += 8
      return Number(extra.readBigUInt64LE(p - 8))
    })
    p = end
  }
  throw new Error('Cannot read ZIP (missing ZIP64 sizes)')
}

function directory(bytes: Buffer) {
  // Search only the EOCD + maximum trailing comment, with a matching end.
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
    if (bytes.readUInt32LE(p) !== 0x06054b50 || p + 22 + bytes.readUInt16LE(p + 20) !== bytes.length) continue
    let count = bytes.readUInt16LE(p + 10)
    let size = bytes.readUInt32LE(p + 12)
    let start = bytes.readUInt32LE(p + 16)
    check(bytes.readUInt32LE(p + 4) === 0 && bytes.readUInt16LE(p + 8) === count, 'multi-disk archive')
    let end = p
    if (count === 0xffff || size === 0xffffffff || start === 0xffffffff || (p >= 20 && bytes.readUInt32LE(p - 20) === 0x07064b50)) {
      check(p >= 20 && bytes.readUInt32LE(p - 20) === 0x07064b50
        && bytes.readUInt32LE(p - 16) === 0 && bytes.readUInt32LE(p - 4) === 1)
      end = Number(bytes.readBigUInt64LE(p - 12))
      check(end + 56 <= p - 20 && bytes.readUInt32LE(end) === 0x06064b50
        && end + 12 + Number(bytes.readBigUInt64LE(end + 4)) === p - 20
        && bytes.readBigUInt64LE(end + 16) === 0n)
      count = Number(bytes.readBigUInt64LE(end + 32))
      check(Number(bytes.readBigUInt64LE(end + 24)) === count)
      size = Number(bytes.readBigUInt64LE(end + 40))
      start = Number(bytes.readBigUInt64LE(end + 48))
    }
    check(start + size === end)
    return { count, start, end }
  }
  throw new Error('Cannot read ZIP (missing central directory)')
}

/** In-memory only. No filenames, archive comments or data appear in errors. */
export function readZip(input: Uint8Array, limits: Partial<ZipLimits> = {}): Map<string, Buffer> {
  const limit = { ...zipDefaults, ...limits }
  check(Object.values(limit).every(n => Number.isSafeInteger(n) && n > 0), 'invalid limit')
  check(input.byteLength <= limit.maxArchiveBytes, 'archive too large')
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  const { count, start, end } = directory(bytes)
  check(count <= limit.maxEntries, 'too many entries')
  const seen = new Set<string>()
  const entries = []
  let sum = 0
  let pos = start
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && bytes.readUInt32LE(pos) === 0x02014b50)
    const flags = bytes.readUInt16LE(pos + 8)
    const method = bytes.readUInt16LE(pos + 10)
    const crc = bytes.readUInt32LE(pos + 16)
    const nameEnd = pos + 46 + bytes.readUInt16LE(pos + 28)
    const extraEnd = nameEnd + bytes.readUInt16LE(pos + 30)
    const next = extraEnd + bytes.readUInt16LE(pos + 32)
    check(next <= end && bytes.readUInt16LE(pos + 34) === 0)
    check((flags & ~0x080e) === 0 && (method === 0 || method === 8), 'encrypted or unsupported entry')
    const nameBytes = bytes.subarray(pos + 46, nameEnd)
    const name = safeName(nameBytes)
    const key = name.normalize('NFKC').toLowerCase().replace(/\/$/, '')
    check(!seen.has(key), 'duplicate path')
    seen.add(key)
    const dir = name.endsWith('/')
    const attrs = bytes.readUInt32LE(pos + 38)
    const type = attrs >>> 28
    check((type === 0 || type === (dir ? 4 : 8)) && (attrs & 0x400) === 0
      && (dir || !(attrs & 16)), 'non-regular file')
    const [size, packed, offset] = sizes(bytes.subarray(nameEnd, extraEnd), [
      bytes.readUInt32LE(pos + 24), bytes.readUInt32LE(pos + 20), bytes.readUInt32LE(pos + 42),
    ])
    check(size !== undefined && packed !== undefined && offset !== undefined)
    sum += size
    check(size <= limit.maxEntryBytes && sum <= limit.maxBytes && size <= packed * limit.maxRatio, 'expansion limit')
    check((!dir || size === 0) && (method !== 0 || size === packed))
    check(offset + 30 <= start && bytes.readUInt32LE(offset) === 0x04034b50
      && bytes.readUInt16LE(offset + 6) === flags && bytes.readUInt16LE(offset + 8) === method, 'local header mismatch')
    const fileNameEnd = offset + 30 + bytes.readUInt16LE(offset + 26)
    const from = fileNameEnd + bytes.readUInt16LE(offset + 28)
    const to = from + packed
    check(to <= start && bytes.subarray(offset + 30, fileNameEnd).equals(nameBytes), 'local name or size mismatch')
    const local = [bytes.readUInt32LE(offset + 22), bytes.readUInt32LE(offset + 18)]
    let after = to
    if (flags & 8) {
      const wide = local.includes(0xffffffff) || bytes.readUInt32LE(pos + 24) === 0xffffffff
      const matches = (p: number) => p + (wide ? 20 : 12) <= start && bytes.readUInt32LE(p) === crc &&
        (wide ? Number(bytes.readBigUInt64LE(p + 4)) === packed && Number(bytes.readBigUInt64LE(p + 12)) === size
          : bytes.readUInt32LE(p + 4) === packed && bytes.readUInt32LE(p + 8) === size)
      if (!matches(to)) {
        check(to + 4 <= start && bytes.readUInt32LE(to) === 0x08074b50 && matches(to + 4), 'invalid data descriptor')
        after += 4
      }
      after += wide ? 20 : 12
    } else {
      const [rawSize, rawPacked] = sizes(bytes.subarray(fileNameEnd, from), local)
      check(rawSize === size && rawPacked === packed && bytes.readUInt32LE(offset + 14) === crc, 'local size or CRC mismatch')
    }
    entries.push({ name, offset, from, to, after, method, size, crc, dir })
    pos = next
  }
  check(pos === end)
  entries.sort((a, b) => a.offset - b.offset)
  let previous = 0
  for (const entry of entries) {
    check(entry.offset >= previous, 'overlapping entries')
    previous = entry.after
  }
  const result = new Map<string, Buffer>()
  for (const e of entries) {
    const compressed = bytes.subarray(e.from, e.to)
    let data: Buffer
    try {
      data = e.method === 0 ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: Math.max(1, e.size) })
    } catch { throw new Error('Cannot read ZIP (invalid deflate data)') }
    check(data.length === e.size && crc32(data) === e.crc, 'size or CRC mismatch')
    if (!e.dir) result.set(e.name, data)
  }
  return result
}
