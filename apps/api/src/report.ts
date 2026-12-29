import { HttpError, invalid, json, readJson } from './http.js'
import type { Database, Env } from './types.js'

const minute = 60_000
const tolerance = 5 * minute
const encoder = new TextEncoder()
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const unsigned = (n: unknown, maximum: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= maximum
const hex = (data: ArrayBuffer) => Array.from(new Uint8Array(data), byte => byte.toString(16).padStart(2, '0')).join('')
const hash = async (s: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(s)))
const key = (text: string, usage: 'sign' | 'verify') =>
  crypto.subtle.importKey('raw', encoder.encode(text), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])

// A limit check is one conditional SQL statement. A saturated bucket does not
// grow on subsequent attempts. The pseudonym is scoped to this purpose/window.
async function reserve(db: Database, signer: CryptoKey, scope: string, value: string, max: number, period: number) {
  const now = Date.now()
  const start = Math.floor(now / period) * period
  const digest = hex(await crypto.subtle.sign('HMAC', signer, encoder.encode(JSON.stringify([scope, start, value]))))
  const accepted = await db.prepare(
    'INSERT INTO rate_buckets (digest, used, expires) VALUES (?, 1, ?) ' +
    'ON CONFLICT(digest) DO UPDATE SET used = used + 1 WHERE used < ? RETURNING used',
  ).bind(digest, start + period, max).first()
  if (!accepted) throw new HttpError(429, 'Too many submissions', {
    'Retry-After': String(Math.ceil((start + period - now) / 1000)),
  })
}

async function limiter(env: Env) {
  if (!env.RATE_SECRET || encoder.encode(env.RATE_SECRET).length < 32) {
    throw new HttpError(503, 'Reporting unavailable')
  }
  return key(env.RATE_SECRET, 'sign')
}

export async function throttle(request: Request, env: Env, purpose: 'enqueue' | 'reports') {
  const signer = await limiter(env)
  // Only trust Cloudflare's edge header. A public origin behind another proxy
  // must strip client-supplied values. Missing addresses share a fallback.
  const address = request.headers.get('CF-Connecting-IP')
  const source = address && /^[a-f0-9:.]{2,45}$/i.test(address) ? address.toLowerCase() : 'unknown'
  if (purpose === 'enqueue') {
    await reserve(env.DB, signer, 'queue-source', source, 8, minute)
    await reserve(env.DB, signer, 'queue-global', '', 60, minute)
  } else {
    await reserve(env.DB, signer, 'batch-source', source, 6, 60 * minute)
    await reserve(env.DB, signer, 'batch-global', '', 120, minute)
  }
}

export async function receiveMigration(request: Request, env: Env) {
  const { body } = await readJson(request)
  const { version, batch, sessions, skills } = body
  if (version !== 1 || typeof batch !== 'string' || !uuid.test(batch) ||
      !unsigned(sessions, 10_000) || !unsigned(skills, 1_000) || !(sessions || skills)) invalid()
  const [digest, payload] = await Promise.all([hash(batch), hash(JSON.stringify([version, batch, sessions, skills]))])
  const { DB } = env
  // Retry markers store a digest including the random batch UUID. No individual
  // counts, report timestamps or addresses are stored alongside the marker.
  const existing = await DB.prepare('SELECT payload FROM report_batches WHERE digest=?').bind(digest).first<{ payload: string }>()
  if (existing) return previous(existing.payload, payload)
  await throttle(request, env, 'reports')
  const claim = crypto.randomUUID()
  // D1 executes a batch in one transaction. Only the winning claim adds to totals.
  // Concurrent submissions with the same UUID cannot race the initial fast-path.
  const result = await DB.batch<{payload: string, claim: string}>([
    DB.prepare('INSERT INTO report_batches (digest, payload, claim) ' +
      'SELECT ?, ?, ? FROM report_totals WHERE id=1 ON CONFLICT DO NOTHING')
      .bind(digest, payload, claim),
    DB.prepare('UPDATE report_totals SET batches=batches+1, sessions=sessions+?, skills=skills+? WHERE id=1 ' +
      'AND EXISTS (SELECT 1 FROM report_batches WHERE digest=? AND claim=?)').bind(sessions, skills, digest, claim),
    DB.prepare('SELECT payload, claim FROM report_batches WHERE digest=?').bind(digest),
  ])
  const row = result[2]?.results[0]
  if (!row) throw Error('Missing batch marker')
  if (row.claim !== claim) return previous(row.payload, payload)
  return json({ accepted: true, duplicate: false }, 201)
}

function previous(existing: string, payload: string) {
  if (existing !== payload) throw new HttpError(409, 'Batch already recorded with different counts')
  return json({ accepted: true, duplicate: true })
}

function siteKey(env: Env, siteId: string): string {
  if (!env.SITE_KEYS) throw new HttpError(503, 'Site reporting unavailable')
  const keys: unknown = JSON.parse(env.SITE_KEYS)
  if (keys && typeof keys === 'object' && !Array.isArray(keys) && Object.hasOwn(keys, siteId)) {
    const text = (keys as Record<string, unknown>)[siteId]
    if (typeof text === 'string' && text.length >= 32) return text
  }
  throw new HttpError(403, 'Invalid site signature')
}

export async function receiveBlock(request: Request, env: Env) {
  const signature = request.headers.get('x-byeclaude-signature')
  if (!signature || !/^[a-f0-9]{64}$/.test(signature)) throw new HttpError(403, 'Invalid site signature')
  const { body, bytes } = await readJson(request)
  const { siteId, nonce, timestamp, count } = body
  if (typeof siteId !== 'string' || !/^[\w-]{8,96}$/.test(siteId) || typeof nonce !== 'string' || !uuid.test(nonce) ||
      count !== 1 || typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) ||
      Math.abs(Date.now() - timestamp) > tolerance) invalid()
  const verifier = await key(siteKey(env, siteId), 'verify')
  const mac = Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16))
  if (!await crypto.subtle.verify('HMAC', verifier, mac, bytes)) throw new HttpError(403, 'Invalid site signature')
  const { DB } = env
  // Different Worker sites can share an egress address. Quota by authenticated
  // issuer, independent of the untrusted request headers or original crawler IP.
  await reserve(DB, await limiter(env), 'site', siteId, 300, minute)
  const digest = await hash(siteId + ':' + nonce)
  const claim = crypto.randomUUID()
  const result = await DB.batch<{ claim: string }>([
    DB.prepare('INSERT INTO report_nonces (digest, claim, expires) ' +
      'SELECT ?, ?, ? FROM report_totals WHERE id=1 ON CONFLICT DO NOTHING')
      .bind(digest, claim, Date.now() + 2 * tolerance + 1),
    DB.prepare('UPDATE report_totals SET blocks=blocks+1 WHERE id=1 ' +
      'AND EXISTS (SELECT 1 FROM report_nonces WHERE digest=? AND claim=?)').bind(digest, claim),
    DB.prepare('SELECT claim FROM report_nonces WHERE digest=?').bind(digest),
  ])
  const row = result[2]?.results[0]
  if (!row) throw Error('Missing event marker')
  if (row.claim !== claim) throw new HttpError(409, 'Duplicate site event')
  return json({ accepted: true }, 201)
}

export async function expire(db: Database) {
  const now = Date.now()
  await db.batch([
    db.prepare('DELETE FROM rate_buckets WHERE expires <= ?').bind(now),
    db.prepare('DELETE FROM report_nonces WHERE expires <= ?').bind(now),
  ])
}

export async function totals(db: Database) {
  const row = await db.prepare('SELECT batches, sessions, skills, blocks FROM report_totals WHERE id=1')
    .first<{batches: number, sessions: number, skills: number, blocks: number}>()
  if (!row) throw Error('Missing public counters')
  const { batches, sessions, skills, blocks } = row
  return { reports: { batches, sessions, skills }, blocks: { count: blocks } }
}
