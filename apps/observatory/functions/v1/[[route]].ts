/** Pass only API headers. Cookies, credentials and client-supplied forwarding chains stay out. */
export async function onRequest({ request, env }: {
  request: Request, env: { OBSERVATORY_API: { fetch(request: Request): Promise<Response> } }
}) {
  if (!env.OBSERVATORY_API) return Response.json({ error: 'Service unavailable' }, { status: 503 })
  const headers = new Headers()
  for (const key of ['accept','content-encoding','content-type','content-length','cf-connecting-ip','x-byeclaude-signature','origin','sec-fetch-site']) {
    const value = request.headers.get(key)
    if (value) headers.set(key, value)
  }
  return env.OBSERVATORY_API.fetch(new Request(request, { headers, redirect: 'manual' }))
}
