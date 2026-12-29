import { describe, expect, test } from 'vitest'
import { readZip } from '../packages/bridge/src/zip.js'
import { zipFixture } from './archive-fixtures.js'

describe('bounded ZIP reader', () => {
  test.each([false, true])('accepts directories, UTF-8, stored and deflated files with descriptors (ZIP64 %s)', zip64 => {
    const data = zipFixture([
      { name: 'export/', text: '', attr: 0x41ed0010 },
      { name: 'export/记忆.md', text: '开源' },
      { name: '元数据.txt', text: 'sample', descriptor: 'signed', stored: true },
      { name: 'data', text: 'plain descriptor', descriptor: 'plain' },
      { name: 'empty', text: '', stored: true },
    ], zip64)
    const entries = readZip(data)
    expect([...entries.keys()]).toEqual(['export/记忆.md', '元数据.txt', 'data', 'empty'])
    expect(entries.get('export/记忆.md')?.toString()).toBe('开源')
    expect(entries.get('data')?.toString()).toBe('plain descriptor')
  })
  test.each(['../escape', 'dir/./escape', 'C:local', 'c:/absolute', '/root', 'a\\..\\x', 'a//b', 'a\0',
    'a/b:zone', 'a/aux.txt', 'a/．．/b', 'a. /b'])('rejects unsafe paths (%#)', name => {
    expect(() => readZip(zipFixture([{ name, text: '' }]))).toThrow(/unsafe path/)
  })
  test('rejects symlinks and reparse points and normalized path collisions', () => {
    for (const attr of [0xa1ff0000, 0x400]) {
      expect(() => readZip(zipFixture([{ name: 'link', text: 'target', attr }]))).toThrow('non-regular file')
    }
    expect(() => readZip(zipFixture([{ name: 'a', text: '' }, { name: 'Ａ', text: '' }]))).toThrow('duplicate path')
  })
  test('rejects encrypted files, local header mismatches, bad CRCs and truncation', () => {
    const create = () => zipFixture([{ name: 'doc', text: 'payload', stored: true }])
    const local = create()
    local[30] = 0x42
    expect(() => readZip(local)).toThrow(/local name/)
    const crc = create()
    crc[33] = 0x42
    expect(() => readZip(crc)).toThrow(/CRC/)
    const header = create()
    header[6] = 1
    expect(() => readZip(header)).toThrow(/header/)
    const encrypted = create()
    encrypted[40 + 8] = 1
    expect(() => readZip(encrypted)).toThrow(/encrypted/)
    expect(() => readZip(create().subarray(0, -3))).toThrow(/central directory/)
  })
  test('rejects invalid lengths and bounded expansion before decompression', () => {
    const data = zipFixture([{ name: 'x', text: 'A'.repeat(3000) }, { name: 'y', text: 'x' }])
    expect(() => readZip(data, { maxBytes: 3000 })).toThrow(/expansion/)
    expect(() => readZip(data, { maxEntryBytes: 2999 })).toThrow(/expansion/)
    expect(() => readZip(data, { maxRatio: 100 })).toThrow(/expansion/)
    expect(() => readZip(data, { maxEntries: 1 })).toThrow(/entries/)
    expect(() => readZip(data, { maxArchiveBytes: 1 })).toThrow(/large/)
    expect(() => readZip(data, { maxRatio: Number.NaN })).toThrow(/invalid limit/)
    const lie = zipFixture([{ name: 'x', text: 'A'.repeat(3000) }])
    const central = lie.indexOf(Buffer.from('504b0102', 'hex'))
    lie.writeUInt32LE(2, 22)
    lie.writeUInt32LE(2, central + 24)
    expect(() => readZip(lie)).toThrow('invalid deflate')
  })
})
