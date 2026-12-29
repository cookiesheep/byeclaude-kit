// Screen-print primitives. The font metrics are read only after document.fonts.ready.
'use strict'
const { art, cues, lang } = window
const cn = lang === 'zh', copy = window.scripts[lang]
const K = '#121211', P = '#fff6df', O = '#ff5425', Y = '#ffda38', W = '#f7f4ef'
const cut = (x, a=0, b=1) => Math.min(b, Math.max(a, x))
const seg = (f,a,b) => cut((f-a)/(b-a))
const ease = u => 1-(1-u)**3
const B = n => (cues.drop / cues.fps) + n * 60 / cues.bpm
const F = n => Math.round(B(n) * cues.fps)
const cmd = Object.fromEntries(cues.commands.map(c=>[c.key,c]))
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const group = (transform,body,opts='') => `<g transform="${transform}" ${opts}>${body}</g>`
const tr = (x,y,a=0,s=1) => `translate(${x} ${y}) rotate(${a}) scale(${s})`
const path = (d,color,opts='') => `<path d="${d}" fill="${color}" ${opts}/>`
const rect = (x,y,w,h,c,r=0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`
const point = (x,y,r,c) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`
const line = (x,y,x2,y2,c,sw=3) => path(`M${x} ${y}L${x2} ${y2}`,'none',`stroke="${c}" stroke-width="${sw}"`)
const marks = (x,y,c) => group(tr(x,y),path('M-19 0H19M0-19V19M13 0a13 13 0 1 0-26 0a13 13 0 1 0 26 0','none',`stroke="${c}" stroke-width="2.6"`))
const dot = id => `url(#${id})`
const defs = art.hatches + '<defs>'+[['dots',K,10,2.25], ['dust',P,10,1.7],['grid',K,17,5.3],['dial',O,12,2.9]].map(([id,color,step,r]) =>
  `<pattern id="${id}" width="${step}" height="${step}" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">${point(step/2,step/2,r,color)}</pattern>`
).join('')+'</defs>'
function random(seed) {
  let a=seed
  return () => ((a = (Math.imul(1664525,a) + 1013904223) >>> 0)/4294967296)
}
const measure = document.createElement('canvas').getContext('2d')
const metrics = new Map()
const weight = {Poster:400,Sans:895,CN:910,Mono:760,Book:740}
function type(s,face='Poster',bold) {
  const cnType = /[\u3000-\u9fff\uff00-\uffef]/.test(s)
  if (cnType && face==='Poster') face='CN'
  const wt = bold ?? weight[face]
  const family = face+',CN'
  const key = wt+family+s
  if (!metrics.has(key)) {
    measure.font = `${wt} 160px ${family}`
    const m=measure.measureText(s)
    metrics.set(key,{face,family,wt,L:m.actualBoundingBoxLeft,A:m.actualBoundingBoxAscent,
      w:m.actualBoundingBoxRight+m.actualBoundingBoxLeft, h:m.actualBoundingBoxAscent+m.actualBoundingBoxDescent,
      adv:m.width})
  }
  return metrics.get(key)
}
// Ink bounds, not the em square, determine display alignment and the poster grid.
function ink(s,x,y,w,h,c=K,face='Poster',bold) {
  if (!s) return ''
  const m=type(s,face,bold)
  const sy=h/m.h, sx=w==null?sy:w/m.w
  return group(`translate(${x} ${y}) scale(${sx} ${sy})`,
    `<text data-cap="true" x="${m.L}" y="${m.A}" font-size="160" font-weight="${m.wt}" font-family="${m.family}" fill="${c}">${esc(s)}</text>`)
}
function row(s,x,y,size,c=P,face='Mono',max=Infinity,bold) {
  if (!s) return ''
  const m=type(s,face,bold)
  const k=Math.min(1,max/(m.adv*size/160))
  return group(`translate(${x} ${y}) scale(${k} 1)`,
    `<text font-size="${size}" font-weight="${m.wt}" font-family="${m.family}" fill="${c}" xml:space="preserve">${esc(s)}</text>`)
}
function typeIn(f,c,x,y,size,width,color,caret,start='$ ',stop=c.enter) {
  const n=cut(Math.floor((f-c.start)/c.step)+1,0,c.text.length)
  const txt=start+c.text.slice(0,n)
  const advance = size * type(start+c.text,'Mono').adv / 160
  const scale=Math.min(1,(width-size*.75)/advance)
  const cursor=f<stop && (n<c.text.length || (f-c.start)%22<12)
  return group(`translate(${x} ${y}) scale(${scale} 1)`,row(txt,0,0,size,color)+
    (cursor?rect(size*type(txt,'Mono').adv/160+6,-size*.8,size*.52,size*.94,caret):''))
}
function ripped(w,h,c,k=6) {
  const r=random(Math.round(w*17+h))
  const n=Math.max(6,Math.floor(h/7))
  const left=Array.from({length:n+1},(_,i)=>[Math.round(k*r()*2-k),Math.round(i*h/n)])
  const right=left.toReversed().map(([x,y])=>[w-x,y])
  return path('M'+[...left,...right].map(x=>x.join(' ')).join(' ')+'Z',c)
}
function tape(text,x,y,w,h,angle,bg=K,fg=P,face='Sans') {
  return group(tr(x,y,angle),ripped(w,h,bg)+ink(text,.055*w,.21*h,.89*w,.58*h,fg,face))
}
function rays(x,y,angle,s,c=K) {
  return group(tr(x,y,angle,s),path('M0-11L75-61L90-47L9-4ZM17 2L145-12L131 14L17 9ZM1 17L105 52L80 69L-6 25Z',c))
}
function underline(x,y,w,c=K) {
  return group(`translate(${x} ${y}) scale(${w/800} 1)`,path('M0 11Q294-12 798 2L750 8L799 12L770 17Q326 5 23 38L57 29L4 32L20 23Z M32 42L299 24L97 40Z M515 19L770 20L798 26Z',c))
}
function burst(cx,cy,w,a=0,progress=1) {
  const u=cut(progress*1.9),v=cut((progress-.38)*1.65)
  const clip=progress<1?`<defs><clipPath id="slash">${path(`M-3 -3H${u*32-3}V${u*32-3}H-3ZM27-4H${27-v*32}V${v*32-4}H27Z`,K)}</clipPath></defs>`:''
  const shape=progress<1?art.burst.replace('<g transform="translate(6.4','<g clip-path="url(#slash)" transform="translate(6.4'):art.burst
  return group(tr(cx,cy,a,w/26)+' translate(-14 -10.5)',clip+shape)
}
function flightCase(x,y,s,a,f=1000) {
  const luggage = art.case.replace(/<g transform="([^"]+)" data-lane="([^"]+)">[\s\S]+?<\/g>/g,(g,rot,key)=>{
    const i=['SESSIONS','SKILLS','MCP','MEMORY'].indexOf(key)
    const age=f-cues.stickers[i]
    if (age<0) return ''
    const pop=[1.12,.93,1.045,1.01][age]??1
    const flash = age>5?'':rays(i%2?134:-134,i<2?-22:28,i%2?-27:200,(6-age)/21,Y)
    return g.replace(rot,rot+' scale('+pop+')')+flash
  })
  return group(tr(x,y,a,s),luggage+art.grip,'class="case"')
}
function plate(content,w=1920,h=1080,texture=true) {
  const svg=`<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" fill="none">${defs}${content}</svg>`
  if (/NaN|undefined|Infinity|<script/i.test(svg)) throw Error('Malformed plate')
  document.getElementById('stage').innerHTML=svg
  document.getElementById('paper').style.display=texture?'block':'none'
}
function paperGrain() {
  const canvas=document.getElementById('paper')
  const g=canvas.getContext('2d')
  const r=random(90210)
  // A stationary pair of ink screens. No flickering random noise or blur filters.
  for (let i=0;i<39000;i++) {
    const x=r()*1920,y=r()*1350
    const k=r()
    g.globalAlpha=.07+(k>.96?.28:.12)*r()
    g.fillStyle=r()>.5?K:P
    g.fillRect(x,y,.55+r()*(k>.99?5:1.5),.6+r()*1.1)
  }
  for (let i=0;i<370;i++) {
    g.globalAlpha=r()*.24
    g.fillStyle=r()>.4?P:K
    g.save()
    g.translate(r()*1920,r()*1350)
    g.rotate(r()*6)
    g.fillRect(0,0,2+r()*12,.5+r())
    g.restore()
  }
}
paperGrain()
