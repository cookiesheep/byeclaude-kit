import { isRepositoryName } from '../../../packages/shield/src/github-evidence.js'
import type { Env } from './types.js'
export { isRepositoryName }

const bytes = new TextEncoder()
const hex = (data: ArrayBuffer) => Array.from(new Uint8Array(data), n => n.toString(16).padStart(2, '0')).join('')
const domain = 'byeclaude-kit:repo-queue:v1:'

async function keys(env: Env) {
  if (!env.RATE_SECRET || bytes.encode(env.RATE_SECRET).length < 32) throw Error('Submission queue unavailable')
  const raw = await crypto.subtle.digest('SHA-256', bytes.encode(domain + 'seal:' + env.RATE_SECRET))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** Manual submissions may contain private names. Never log or persist them in cleartext. */
export async function enqueue(env: Env, repo: string) {
  if (!isRepositoryName(repo)) throw Error('Invalid GitHub repository name')
  const key = await keys(env)
  const plain = bytes.encode(repo.toLowerCase())
  const signing = await crypto.subtle.importKey('raw', bytes.encode(domain + 'dedup:' + env.RATE_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = hex(await crypto.subtle.sign('HMAC', signing, plain))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes.encode(digest) }, key, plain)
  const payload = btoa(String.fromCharCode(...iv, ...new Uint8Array(sealed)))
  const now = Date.now()
  await env.DB.prepare('INSERT INTO github_requests (digest, payload, due, expires) VALUES (?,?,?,?) ' +
    'ON CONFLICT(digest) DO UPDATE SET payload=excluded.payload, due=excluded.due, attempts=0, expires=excluded.expires ' +
    'WHERE github_requests.expires<=?').bind(digest, payload, now, now + 86400000, now).run()
}

export async function unseal(env: Env, digest: string, payload: string) {
  try {
    const key = await keys(env)
    const packet = Uint8Array.from(atob(payload), c => c.charCodeAt(0))
    const decrypted = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: packet.subarray(0, 12), additionalData: bytes.encode(digest),
    }, key, packet.subarray(12))
    const slug = new TextDecoder('utf-8', { fatal: true }).decode(decrypted)
    return isRepositoryName(slug) ? slug : null
  } catch { return null } // Invalid packet or the operator rotated the queue secret.
}
