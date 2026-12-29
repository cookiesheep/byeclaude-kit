import { agents, BOTS_CHECKED, BOTS_PREFIXES, BOTS_PUBLISHED, BOTS_URL, type EdgeOptions } from './edge-snapshot.js'

// This module is copied verbatim to edge runtimes. It only uses Web Platform APIs.
// Keep the generated source independent of Node polyfills and npm-installed libraries.
const runtime = String.raw`
const hour = 3600000
const maxAge = 24 * hour
const failedRefreshDelay = 60000
const products = /(?:^|[^a-z0-9_-])(claudebot|claude-searchbot|claude-user)(?=$|[^a-z0-9_-])/gi
let nextTry = 0
let inFlight

function ipv4(ip) {
  const words = ip.split('.')
  if (words.length !== 4 || words.some(s => !/^(?:0|[1-9]\d{0,2})$/.test(s) || Number(s) > 255)) return null
  return words.reduce((value, word) => value * 256n + BigInt(word), 0n)
}

function addr(ip) {
  if (typeof ip !== 'string' || ip.length > 45 || !/^[0-9a-f:.]+$/i.test(ip)) return null
  if (!ip.includes(':')) {
    const value = ipv4(ip)
    return value === null ? null : { value, bits: 32 }
  }
  if (ip.includes('.')) {
    const end = ip.lastIndexOf(':') + 1
    const tail = ipv4(ip.slice(end))
    if (tail === null) return null
    ip = ip.slice(0, end) + (tail >> 16n).toString(16) + ':' + (tail & 65535n).toString(16)
  }
  const parts = ip.split('::')
  if (parts.length > 2) return null
  const left = parts[0] ? parts[0].split(':') : []
  const right = parts[1] ? parts[1].split(':') : []
  const gap = 8 - left.length - right.length
  if (parts.length === 1 ? gap !== 0 : gap < 1) return null
  const words = [...left, ...Array(gap).fill('0'), ...right]
  if (words.some(s => !/^[0-9a-f]{1,4}$/i.test(s))) return null
  const value = words.reduce((n, word) => n * 65536n + BigInt('0x' + word), 0n)
  return value >> 32n === 65535n ? { value: value & 0xffffffffn, bits: 32 } : { value, bits: 128 }
}

function subnet(cidr, bits) {
  if (typeof cidr !== 'string' || !/^[a-f0-9:.]+\/(?:[1-9]\d{0,2})$/i.test(cidr)) throw Error('Unexpected prefix')
  const [ip, width] = cidr.split('/')
  const address = addr(ip)
  if (!address || address.bits !== bits || +width > bits || +width < (bits === 32 ? 16 : 32)) {
    throw Error('Invalid or unexpectedly broad prefix')
  }
  const shift = BigInt(bits - Number(width))
  const network = address.value >> shift
  if (network << shift !== address.value) throw Error('Not a network address')
  if (bits === 32) {
    const a = Number(address.value >> 24n)
    const b = Number(address.value >> 16n & 255n)
    if (!a || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 ||
      a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b < 128) {
      throw Error('Non-public network')
    }
  } else if (address.value >> 125n !== 1n) throw Error('Non-public network')
  return { network, shift, bits, cidr }
}

function snapshot(data, seen) {
  const published = Date.parse(data.creationTime)
  if (!Number.isFinite(published) || published < Date.parse(seed.published) ||
    published > seen + 300000 || !Array.isArray(data.prefixes) ||
    data.prefixes.length === 0 || data.prefixes.length > 512) throw Error('Bad IP snapshot')
  const rules = data.prefixes.map(entry => {
    if (typeof entry?.ipv4Prefix === 'string' && !('ipv6Prefix' in entry)) return subnet(entry.ipv4Prefix, 32)
    if (typeof entry?.ipv6Prefix === 'string' && !('ipv4Prefix' in entry)) return subnet(entry.ipv6Prefix, 128)
    throw Error('Unrecognized IP entry')
  })
  if (new Set(rules.map(r => r.cidr)).size !== rules.length) throw Error('Duplicate prefix')
  return { rules, seen, published }
}

let recent = {
  rules: seed.prefixes.map(cidr => subnet(cidr, 32)),
  seen: Date.parse(seed.checked),
  published: Date.parse(seed.published)
}

export async function pullRanges() {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2500)
  try {
    const response = await fetch(seed.url, {
      redirect: 'error', signal: controller.signal, credentials: 'omit',
      headers: { accept: 'application/json' }
    })
    if (response.status !== 200 || !response.body) throw Error('Range feed unavailable')
    const reader = response.body.getReader()
    let length = 0
    let body = ''
    const decoder = new TextDecoder('utf-8', { fatal: true })
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 131072) { controller.abort(); throw Error('Oversized range feed') }
      body += decoder.decode(value, { stream: true })
    }
    const live = snapshot(JSON.parse(body + decoder.decode()), Date.now())
    if (live.published < recent.published) throw Error('Out-of-order range feed')
    return live
  } finally { clearTimeout(timer) }
}

async function current() {
  const now = Date.now()
  if ((now - recent.seen >= hour || now < recent.seen) && now >= nextTry) {
    inFlight ??= pullRanges().then(fresh => { recent = fresh })
      .catch(() => { nextTry = Date.now() + failedRefreshDelay })
      .finally(() => { inFlight = undefined })
    await inFlight
  }
  const age = Date.now() - recent.seen
  return age >= 0 && age <= maxAge ? recent.rules : []
}

async function report(env) {
  const siteId = env?.BYECLAUDE_SITE_ID
  const keyText = env?.BYECLAUDE_SITE_SECRET
  const endpoint = env?.BYECLAUDE_REPORT_URL
  if (!endpoint || !/^[\w-]{8,96}$/.test(siteId || '') || typeof keyText !== 'string' || keyText.length < 32) return
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/v1/blocks') return
  const body = JSON.stringify({ siteId, nonce: crypto.randomUUID(), timestamp: Date.now(), count: 1 })
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)))
  const signature = Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2500)
  try {
    const response = await fetch(url.href, {
      method: 'POST', body, redirect: 'error', credentials: 'omit', signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-byeclaude-signature': signature }
    })
    await response.body?.cancel()
  } finally { clearTimeout(timer) }
}

export async function guard(request, trustedIP, env, context) {
  const path = new URL(request.url).pathname
  if (path === '/robots.txt' || path === '/.well-known/tdmrep.json') return null
  const address = addr(trustedIP)
  if (!address) return null
  const tokens = new Set(Array.from((request.headers.get('user-agent') || '').matchAll(products), match => match[1].toLowerCase()))
  if (tokens.size !== 1 || !seed.agents.some(name => tokens.has(name))) return null
  const matched = (await current()).some(rule =>
    address.bits === rule.bits && (address.value >> rule.shift) === rule.network)
  if (!matched) return null
  if (tokens.has('claudebot') && env?.BYECLAUDE_REPORT_URL && typeof context?.waitUntil === 'function') {
    try { context.waitUntil(report(env).catch(() => {})) } catch { /* Delivery never affects the decision. */ }
  }
  return new Response('Excluded under MITNC-1.1', { status: 403, headers: {
    'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store', 'tdm-reservation': '1'
  } })
}
`

export function guardSource(options: EdgeOptions) {
  const seed = { url: BOTS_URL, checked: BOTS_CHECKED, published: BOTS_PUBLISHED,
    prefixes: BOTS_PREFIXES, agents: agents(options).map(name => name.toLowerCase()) }
  return 'const seed = ' + JSON.stringify(seed, null, 2) + '\n' + runtime
}

export const guardTypes = `export declare function guard(
  request: Request, trustedIP: string | null,
  env: { BYECLAUDE_SITE_ID?: string | undefined, BYECLAUDE_SITE_SECRET?: string | undefined, BYECLAUDE_REPORT_URL?: string | undefined },
  context?: { waitUntil(task: Promise<unknown>): void }
): Promise<Response | null>
`

export const worker = `import { guard } from './guard.mjs'

export default {
  async fetch(request, env, context) {
    // Only trust a Cloudflare-managed ingress. Same-zone Worker hops may change this header.
    const ip = request.cf && !request.headers.has('cf-worker') ? request.headers.get('cf-connecting-ip') : null
    const denied = await guard(request, ip, env, context)
    if (denied) return denied
    const response = env.ASSETS ? await env.ASSETS.fetch(request) : await fetch(request)
    if (response.status === 101 || response.headers.has('tdm-reservation')) return response
    const out = new Response(response.body, response)
    out.headers.set('tdm-reservation', '1')
    return out
  }
}
`

export function nextAdapter(kind: 'middleware' | 'proxy') {
  return `import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server'
import { guard } from './guard.mjs'

export async function __KIND__(request: NextRequest, event: NextFetchEvent) {
  const ip = process.env.VERCEL === '1' ? request.headers.get('x-vercel-forwarded-for') : null
  const blocked = await guard(request, ip, {
    BYECLAUDE_REPORT_URL: process.env.BYECLAUDE_REPORT_URL,
    BYECLAUDE_SITE_ID: process.env.BYECLAUDE_SITE_ID,
    BYECLAUDE_SITE_SECRET: process.env.BYECLAUDE_SITE_SECRET,
  }, event)
  if (blocked) return blocked
  const response = NextResponse.next()
  response.headers.set('TDM-Reservation', '1')
  return response
}
`.replace('__KIND__', kind)
}
