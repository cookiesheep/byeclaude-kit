import { crc32, deflateRawSync } from 'node:zlib'

interface Entry {
  name: string
  text: string
  stored?: boolean
  attr?: number
  descriptor?: 'signed' | 'plain'
}

export function zipFixture(entries: Entry[], zip64 = false): Buffer {
  const blocks: Buffer[] = []
  const index: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const raw = Buffer.from(entry.text)
    const packed = entry.stored ? raw : deflateRawSync(raw)
    const crc = crc32(raw)
    const header = Buffer.alloc(30)
    const extra = Buffer.alloc(zip64 ? 20 : 0)
    const central = Buffer.alloc(46)
    const flags = 0x800 | (entry.descriptor ? 8 : 0)
    const method = entry.stored ? 0 : 8
    if (zip64) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(16, 2)
      extra.writeBigUInt64LE(BigInt(raw.length), 4)
      extra.writeBigUInt64LE(BigInt(packed.length), 12)
    }
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(zip64 ? 45 : 20, 4)
    header.writeUInt16LE(flags, 6)
    header.writeUInt16LE(method, 8)
    header.writeUInt32LE(entry.descriptor ? 0 : crc, 14)
    header.writeUInt32LE(zip64 ? 0xffffffff : entry.descriptor ? 0 : packed.length, 18)
    header.writeUInt32LE(zip64 ? 0xffffffff : entry.descriptor ? 0 : raw.length, 22)
    header.writeUInt16LE(name.length, 26)
    header.writeUInt16LE(extra.length, 28)
    const descriptor = Buffer.alloc(entry.descriptor ? (zip64 ? 20 : 12) + (entry.descriptor === 'signed' ? 4 : 0) : 0)
    if (entry.descriptor) {
      const prefix = entry.descriptor === 'signed' ? 4 : 0
      if (prefix) descriptor.writeUInt32LE(0x08074b50, 0)
      descriptor.writeUInt32LE(crc, prefix)
      descriptor.writeUInt32LE(packed.length, prefix + 4)
      descriptor.writeUInt32LE(raw.length, prefix + (zip64 ? 12 : 8))
    }
    const block = Buffer.concat([header, name, extra, packed, descriptor])
    blocks.push(block)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(zip64 ? 0xffffffff : packed.length, 20)
    central.writeUInt32LE(zip64 ? 0xffffffff : raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(extra.length, 30)
    central.writeUInt32LE(entry.attr ?? 0, 38)
    central.writeUInt32LE(offset, 42)
    index.push(central, name, extra)
    offset += block.length
  }
  const records = Buffer.concat(index)
  const footer = Buffer.alloc(22)
  footer.writeUInt32LE(0x06054b50, 0)
  footer.writeUInt16LE(zip64 ? 0xffff : entries.length, 8)
  footer.writeUInt16LE(zip64 ? 0xffff : entries.length, 10)
  footer.writeUInt32LE(zip64 ? 0xffffffff : records.length, 12)
  footer.writeUInt32LE(zip64 ? 0xffffffff : offset, 16)
  const end = Buffer.alloc(zip64 ? 76 : 0)
  if (zip64) {
    end.writeUInt32LE(0x06064b50, 0)
    end.writeBigUInt64LE(44n, 4)
    end.writeUInt32LE(entries.length, 24)
    end.writeUInt32LE(entries.length, 32)
    end.writeUInt32LE(records.length, 40)
    end.writeUInt32LE(offset, 48)
    end.writeUInt32LE(0x07064b50, 56)
    end.writeUInt32LE(offset + records.length, 64)
    end.writeUInt32LE(1, 72)
  }
  const comment = Buffer.from('zip comment')
  footer.writeUInt16LE(comment.length, 20)
  return Buffer.concat([...blocks, records, end, footer, comment])
}
