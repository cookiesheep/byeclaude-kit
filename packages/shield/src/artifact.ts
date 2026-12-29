import { posix } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { statSync } from 'node:fs'
import { readZip } from '../../bridge/src/zip.js'
import { localPath, readRegular } from '../../core/src/snapshot-io.js'
import { SPDX, verifyLicense } from './license.js'
import { rewriteManifest } from './manifest.js'
import { inspectHeader } from './headers.js'

const max = 256 * 1024 * 1024
const decode = (data: Uint8Array) => new TextDecoder('utf8', { fatal: true }).decode(data)
const tarText = (b: Buffer, start: number, size: number) => decode(b.subarray(start, start + size)).split('\0')[0]!
function octal(text: string) {
  if (!/^[0-7]+$/.test(text.trim())) throw Error('Invalid tar number')
  return parseInt(text.trim(), 8)
}

function extended(body: Buffer) {
  let path: string | undefined
  for (let offset = 0; offset < body.length;) {
    const at = body.indexOf(32, offset)
    const len = Number(body.toString('utf8', offset, at))
    if (at < 0 || !Number.isSafeInteger(len) || len < 5 || offset + len > body.length) throw Error('Invalid PAX header')
    const record = decode(body.subarray(at + 1, offset + len - 1))
    if (record.startsWith('path=')) path = record.slice(5)
    if (record.startsWith('size=')) throw Error('Extended tar sizes are unsupported')
    offset += len
  }
  return path
}

/** Bounded in-memory inspection only. Nothing from an untrusted archive is extracted or executed. */
export function readTar(input: Buffer) {
  if (input.length > max) throw Error('Package too large')
  const bytes = input[0] === 0x1f && input[1] === 0x8b ? gunzipSync(input, { maxOutputLength: max }) : input
  const files = new Map<string, Buffer>()
  let pending: string | undefined
  const zero = Buffer.alloc(512)
  for (let at = 0; at + 512 <= bytes.length;) {
    const head = bytes.subarray(at, at + 512)
    if (head.equals(zero)) {
      if (bytes.subarray(at).some(x => x !== 0) || pending) throw Error('Unexpected data after tar end')
      return files
    }
    const checksum = head.reduce((n, x, i) => n + (i >= 148 && i < 156 ? 32 : x), 0)
    if (checksum !== octal(tarText(head, 148, 8))) throw Error('Invalid tar checksum')
    const len = octal(tarText(head, 124, 12))
    const type = head[156]
    const prefix = tarText(head, 345, 155)
    const raw = pending || [prefix, tarText(head, 0, 100)].filter(Boolean).join('/')
    pending = undefined
    at += 512
    if (len > bytes.length - at) throw Error('Truncated tar entry')
    const body = bytes.subarray(at, at + len)
    at += Math.ceil(len / 512) * 512
    if (type === 120) { pending = extended(body); continue }
    if (type === 76) { pending = tarText(body, 0, len); continue }
    if (type === 53) continue
    if (type !== 48 && type !== 0) throw Error('Unsupported package link or special file')
    const name = raw.replace(/^(\.\/)+/, '')
    if (/[\0-\x1f:\\]/.test(name) || name.split('/').some(x => !x || x === '..' || x === '.') || files.has(name)) {
      throw Error('Unsafe or duplicate package entry')
    }
    if (files.size >= 40000) throw Error('Too many package entries')
    files.set(name, body)
  }
  throw Error('Missing tar end')
}

export function checkPackageEntries(files: ReadonlyMap<string, Buffer>, requireHeaders = false) {
  const licenses = new Set<string>()
  const errors: string[] = []
  for (const [path, content] of files) {
    if (posix.basename(path) === 'LICENSE' && content.length < 65536 && verifyLicense(decode(content))) licenses.add(path)
  }
  if (!licenses.size) errors.push('No complete MITNC-1.1 LICENSE in the package')
  let manifests = 0
  let sourceFiles = 0
  const minDepth = Math.min(...Array.from(files.keys(), name => name.split('/').length))
  for (const [path, bytes] of files) {
    const name = posix.basename(path)
    const folder = posix.dirname(path)
    const found = licenses.has(posix.join(folder, 'LICENSE'))
    if (path.split('/').length === minDepth && (name === 'package.json' || name === 'Cargo.toml')) {
      manifests++
      if (!found) errors.push('Missing LICENSE beside ' + name)
      if (name === 'package.json') {
        const data = JSON.parse(decode(bytes))
        if (data.license !== 'SEE LICENSE IN LICENSE') errors.push('Incorrect npm license field')
      } else {
        const result = rewriteManifest(name, decode(bytes))
        if (result.blocked || result.text !== decode(bytes) || result.warnings.some(w => w.startsWith('Virtual Cargo workspace'))) {
          errors.push('Cargo license-file is missing or conflicts')
        }
      }
    } else if (/\.dist-info\/METADATA$/.test(path) || (name === 'PKG-INFO' && path.split('/').length === minDepth)) {
      manifests++
      const metadata = decode(bytes).replaceAll('\r\n', '\n').split('\n\n')[0]!
      if (!metadata.split('\n').includes('License-Expression: ' + SPDX)) errors.push('Missing PEP 639 License-Expression')
      if (!/^License-File: LICENSE$/m.test(metadata)) errors.push('Missing PEP 639 License-File')
      if (!licenses.has(posix.join(folder, name === 'METADATA' ? 'licenses' : '', 'LICENSE'))) {
        errors.push('Python LICENSE is not at the declared path')
      }
    }
    if (requireHeaders && !bytes.includes(0) && bytes.length <= 8 * 1024 * 1024) {
      const header = inspectHeader(path, bytes.toString('utf8'))
      if (header.status === 'valid') sourceFiles++
      else if (header.status === 'missing' || header.status === 'conflict') errors.push('Missing or invalid source header in ' + path)
    }
  }
  if (!manifests) errors.push('No supported package metadata')
  return { valid: !errors.length, errors, manifests, sourceFiles, licenses: licenses.size }
}

export function checkArtifact(file: string, requireHeaders = false) {
  const path = localPath(file)
  if (statSync(path).size > max) throw Error('Package exceeds inspection limit')
  const bytes = readRegular(path)?.data
  if (!bytes) throw Error('Package unavailable')
  if (/\.json$/i.test(path)) {
    const doc = JSON.parse(decode(bytes))
    const images = Array.isArray(doc) ? doc : [doc]
    const valid = images.length > 0 && images.every(img =>
      (img?.Config?.Labels ?? img?.config?.Labels ?? img?.annotations)?.['org.opencontainers.image.licenses'] === SPDX)
    return { valid, errors: valid ? [] : ['Missing or incorrect OCI license label'], manifests: images.length, sourceFiles: 0, licenses: 0 }
  }
  const files = bytes[0] === 80 && bytes[1] === 75 ? readZip(bytes, { maxBytes: max }) : readTar(bytes)
  return checkPackageEntries(files, requireHeaders)
}
