// Decorative print of the kit mark. No line or point in this graphic represents an event.
export function orbitalMark() {
  const unit = 4
  const dots: string[][] = [[],[],[],[],[]]
  for (let row = 0; row < 42; row++) {
    const y = row / 41
    for (let column = 0; column < 51; column++) {
      const x = column / 50
      const crack = y < .35 ? .554 - .33 * y : y < .48 ? .439 + .86 * (y - .35) : .55 - .12 * (y - .48)
      const dx = Math.min(x, 1 - x)
      const top = dx < .17 ? .2 - dx * 1.13 : dx < .335 ? 0 : (dx - .335) * 1.07
      const bottom = .39 + dx * 1.23
      if (top > y || bottom < y || (x > crack - .045 && x < crack + .038)) continue
      const tone = 1.7 + (1 - y) * 2.2 + .6 * Math.cos(10 * x + y * 3)
      const ix = Math.max(0, Math.min(4, Math.round(tone)))
      const w = [1,1.7,2.4,3,3.7][ix]!
      dots[ix]!.push('M' + (column * unit - 100) + ' ' + (row * unit - 80) + 'h' + w + 'v' + w + 'h-' + w + 'Z')
    }
  }
  const cross = '<path d="M-4 0h8M0-4v8"/>'
  const axes = [[25,96],[119,42],[63,228],[426,203],[467,38],[528,124],[339,255],[209,214]]
    .map(([x,y]) => '<g transform="translate(' + x + ',' + y + ')">' + cross + '</g>').join('')
  const ink = ['#802921','#b03927','#dc4f32','#ff6846','#ff895e']
  return '<svg class="orbit" viewBox="0 0 560 272" fill="none" aria-hidden="true">' +
    '<defs><pattern id="dotfield" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r=".75" fill="#71767e"/></pattern>' +
    '<radialGradient id="glow"><stop stop-color="#ee4821" stop-opacity=".16"/><stop offset="1" stop-color="#df401c" stop-opacity="0"/></radialGradient></defs>' +
    '<rect width="560" height="272" fill="url(#dotfield)" opacity=".25"/><ellipse cx="300" cy="135" rx="233" ry="152" fill="url(#glow)"/>' +
    '<g stroke="#858589" stroke-width=".95" opacity=".74">' + axes + '</g>' +
    '<g transform="translate(286,142) rotate(-16)">' +
    '<g stroke="#9e695b" stroke-width=".8"><ellipse rx="245" ry="66" stroke-dasharray="3 6" opacity=".64"/>' +
    '<ellipse rx="218" ry="54" opacity=".75"/><ellipse rx="173" ry="87" opacity=".48" transform="rotate(42)"/>' +
    '<ellipse rx="123" ry="112" stroke-dasharray="1 6" opacity=".8"/></g>' +
    '<g transform="rotate(9)">' +
    dots.map((p,i) => '<path fill="' + ink[i] + '" d="' + p.join('') + '"/>').join('') +
    '</g><path d="M-205 18C-161 62 96 72 192 25" stroke="#feab83" stroke-width="1.1"/>' +
    '<circle cx="-174" cy="33" r="5" fill="#ff7649"/><circle cx="-174" cy="33" r="10" stroke="#ff7649" opacity=".5"/>' +
    '<circle cx="145" cy="-40" r="3" fill="#ffe3ce"/><circle cx="214" cy="10" r="2.5" fill="#ec6a47"/>' +
    '<path stroke="#ff9468" d="M-110-76v16m-8-8h16M80 85v12m-6-6h12"/></g></svg>'
}
