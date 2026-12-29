import { agents, BOTS_CHECKED, BOTS_PREFIXES, BOTS_URL, type EdgeOptions } from './edge-snapshot.js'

// The generated Nginx policy does not need Lua, JavaScript or real-IP header parsing.
// Group UNIX seconds by common decimal prefixes so a missed refresh expires safely.
function ipPolicy(cidrs: readonly string[], checked: number) {
  const fields: string[] = []
  const end = Math.floor(checked / 1000) + 86400
  for (let at = end - 86400; at < end;) {
    let count = 1
    let suffix = ''
    while (at % (count * 10) === 0 && at + count * 10 <= end) {
      count *= 10
      suffix += '[0-9]'
    }
    fields.push('    ~^' + at / count + suffix + '[.] 1;')
    at += count
  }
  return [
    '# Last HTTPS verification ' + new Date(checked).toISOString(),
    'geo $remote_addr $byeclaude_ip {', '    default 0;',
    ...cidrs.map(cidr => '    ' + cidr + ' 1;'), '}',
    'map $msec $byeclaude_fresh {', '    default 0;', ...fields, '}', '',
  ].join('\n')
}

function maps(options: EdgeOptions) {
  // Each token is checked separately to avoid counting an ambiguous UA.
  const products = ['ClaudeBot', 'Claude-SearchBot', 'Claude-User']
  const vars = products.map((_, i) => '$byeclaude_ua' + i)
  const switches = agents(options).map(agent => products.map(name => name === agent ? 1 : 0).join(''))
  return [
    ...products.flatMap((agent, i) => [
      'map $http_user_agent ' + vars[i] + ' {', '    default 0;',
      '    ~*(^|[^a-z0-9_-])' + agent + '($|[^a-z0-9_-]) 1;', '}',
    ]),
    'map $uri $byeclaude_policy {', '    default 0;', '    /robots.txt 1;', '    /.well-known/tdmrep.json 1;', '}',
    'map "$byeclaude_ip:$byeclaude_fresh:$byeclaude_policy:' + vars.join('') + '" $byeclaude_deny {',
    '    default 0;', ...switches.map(value => '    "1:1:0:' + value + '" 1;'), '}', '',
  ].join('\n')
}

export function nginxHttp(options: EdgeOptions) {
  return ipPolicy(BOTS_PREFIXES, Date.parse(BOTS_CHECKED)) + maps(options)
}

// ipPolicy has no free variables. Serialize the same compiled, tested, dependency-free
// function for Node's stand-alone refresh command, avoiding a second clock implementation.
export function nginxRefresh(options: EdgeOptions) {
  return `import { pullRanges } from './guard.mjs'

const render = __RENDER__
const fresh = await pullRanges()
process.stdout.write(render(fresh.rules.map(rule => rule.cidr), fresh.seen) + __MAPS__)
`.replace('__RENDER__', () => ipPolicy.toString()).replace('__MAPS__', () => JSON.stringify(maps(options)))
}

export const nginxServer = `# Include in a server block. Configure real_ip only for authenticated, trusted upstreams.
if ($byeclaude_deny) { return 403 "Excluded under MITNC-1.1"; }
`

export function guide(options: EdgeOptions) {
  return [
    '# ByeClaude · independent-site guard',
    '',
    'This protects a domain you control. Repository files cannot set policy for github.com or other users of a shared host.',
    'Publishing these files does not change an existing license. Confirm authority over the selected hostname and its assets.',
    '',
    '## Deployment',
    '',
    '1. Serve robots.txt and .well-known/tdmrep.json at the root of each hostname, including documentation subdomains.',
    '   Keep both paths publicly readable. Check the actual HTTP responses after deployment.',
    '2. Keep the rest of this directory outside your static asset bundle. Choose one adapter below.',
    '3. The selected products are ' + agents(options).join(', ') + '. An unselected product still follows the rest of your existing site policy.',
    '   Only an exact product token AND an official address can trigger a 403. This does not establish legal status or prove training.',
    '',
    '## Cloudflare',
    '',
    'Deploy worker.mjs and its adjacent guard.mjs on a proxied Worker route backed by your own origin, or bind static assets as ASSETS.',
    'For static assets run the Worker before assets. Only Cloudflare-managed ingress supplies CF-Connecting-IP.',
    'Worker-to-Worker requests with CF-Worker are ignored. Do not point this handler at an untrusted same-zone intermediary.',
    'The Worker forwards requests for unmatched traffic and preserves an explicit origin TDM-Reservation header.',
    '',
    '## Next.js on Vercel',
    '',
    'Copy guard.mjs, guard.d.mts and exactly one adapter into the same directory at your app root or src.',
    'Choose middleware.ts for the Edge runtime or proxy.ts for the Next.js 16 Node runtime.',
    'If you already have middleware, merge the guard call into it before forwarding the request.',
    'These adapters trust only x-vercel-forwarded-for on Vercel-managed ingress with VERCEL=1. Leave it unset when self-hosting.',
    'Do not enable this setting on a public origin where the sender can choose that header.',
    '',
    '## Nginx',
    '',
    'Include nginx-http.conf in the http block and nginx-server.conf in the protected server block.',
    'Use a direct connection or configure the real_ip module with a trusted proxy allowlist first.',
    'Keep cache bypass and TDM-Reservation policy in your server configuration alongside any inherited security headers.',
    'Refresh hourly using Node 24 or newer. Run node refresh-nginx.mjs > candidate.conf, check its exit status,',
    'then validate the candidate in a staging configuration with nginx -t before an atomic replacement and reload.',
    'A failed refresh must leave the live configuration untouched. The guard stops denying when its 24-hour window expires.',
    'Nginx has no built-in report sender in this kit.',
    '',
    '## Feed and optional delivery',
    '',
    'The seed contains ' + BOTS_PREFIXES.length + ' ranges checked at ' + BOTS_CHECKED + ' from ' + BOTS_URL + '.',
    'Worker and Next.js refresh hourly on matching requests, reject malformed updates and ignore snapshots older than 24 hours.',
    'Missing trusted IP, ambiguous product or expired evidence passes the request without a report.',
    'The official ranges are shared. A request with an unrecognized or false UA can evade identification.',
    '',
    'The default sends no reports. To opt in, set BYECLAUDE_REPORT_URL to your HTTPS Observatory /v1/blocks endpoint,',
    'BYECLAUDE_SITE_ID to the issued opaque site ID and BYECLAUDE_SITE_SECRET to the private server-side signing key.',
    'Use platform secret bindings. Never use a NEXT_PUBLIC_ name, commit a secret or put it in a URL.',
    'Only confirmed ClaudeBot denials trigger a best-effort report. Each report contains a site ID, unique nonce, timestamp and count of one.',
    'No client IP, request URL, prompt, browser header or access log is copied. The receiver sees the edge server network address.',
    'A signed report proves possession of the site key. It is a site attestation, not independent observation by the receiver.',
    '',
    '## Sources',
    '',
    '- [Anthropic crawler controls](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler)',
    '- [TDM Reservation Protocol](https://www.w3.org/community/reports/tdmrep/CG-FINAL-tdmrep-20240510/)',
    '- [Cloudflare request headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)',
    '- [Vercel request headers](https://vercel.com/docs/headers/request-headers)',
    '- [Next.js migration guide](https://nextjs.org/docs/app/guides/upgrading/version-16)',
    '- [Nginx geo module](https://nginx.org/en/docs/http/ngx_http_geo_module.html)',
    '',
  ].join('\n')
}
