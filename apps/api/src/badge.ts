/** No user-controlled text or URLs enter the SVG, even for a malformed slug. */
export function badge(status: 'verified' | 'pending' | 'unknown') {
  const verified = status === 'verified'
  const label = 'MITNC-1.1 · ' + status
  const background = verified ? '#0c6756' : '#525864'
  const mark = verified
    ? '<path d="m103 11 3 3 6-6" fill="none" stroke="white" stroke-width="1.8"/>'
    : '<path d="M103 11h8" stroke="#f6f6f6" stroke-width="1.6"/>'
  const body = '<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="' + label +
    '" width="186" height="22" viewBox="0 0 186 22"><title>' + label + '</title>' +
    '<rect width="186" height="22" rx="4" fill="#22272d"/>' +
    '<path d="M94 0h88q4 0 4 4v14q0 4-4 4H94Z" fill="' + background + '"/>' +
    '<path fill="#ff6839" d="M8 9l3-3h3l2 2-2 3 2 1-1 4-7-6zm10-1 2-2h2l3 3v1l-8 7 1-6-2-1z"/>' +
    mark + '<g font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" fill="white" text-anchor="middle">' +
    '<text x="58" y="15">MITNC-1.1</text><text x="147" y="15">' + status + '</text></g></svg>'
  return new Response(body, { headers: {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Cache-Control': 'public, max-age=60, must-revalidate',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  } })
}
