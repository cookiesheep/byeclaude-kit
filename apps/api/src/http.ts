const limit = 1024
export class HttpError extends Error {
  readonly status: number
  readonly headers: Record<string, string>
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message)
    this.status = status
    this.headers = headers
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(data, { status, headers: {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  } })
}

export function requireMethod(request: Request, ...methods: string[]) {
  if (!methods.includes(request.method)) throw new HttpError(405, 'Method not allowed', { Allow: methods.join(', ') })
  if (request.method !== 'POST') return
  const origin = request.headers.get('Origin')
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    throw new HttpError(403, 'Cross-site submissions are disabled')
  }
}

export function invalid(): never { throw new HttpError(400, 'Invalid payload') }

// CLI and edge submissions are flat JSON, with no display text, free-form fields
// or whitespace inside strings. Reject ambiguous duplicates and numeric coercion.
export async function readJson(request: Request) {
  const type = request.headers.get('Content-Type') ?? ''
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(type) ||
      request.headers.has('Content-Encoding')) throw new HttpError(415, 'Use uncompressed UTF-8 JSON')
  const declared = request.headers.get('Content-Length')
  const tooLarge = () => new HttpError(413, 'Payload too large')
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) throw tooLarge()
  if (!request.body) invalid()
  const reader = request.body.getReader()
  const buffer = new Uint8Array(limit)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) {
        void reader.cancel().catch(() => {})
        throw tooLarge()
      }
      buffer.set(value, length - value.byteLength)
    }
  } finally { reader.releaseLock() }
  if (declared && Number(declared) !== length) invalid()
  const bytes = buffer.subarray(0, length)
  let data: unknown, raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    data = JSON.parse(raw)
  } catch { invalid() }
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 4 ||
      raw.replace(/[ \t\r\n]/g, '') !== JSON.stringify(data)) invalid()
  return { body: data as Record<string, unknown>, bytes }
}
