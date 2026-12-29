'use strict'
function seal(x,y,r,stamp,angle=-13) {
  const red='#e43612'
  const ring=(size,width)=>`<circle cx="0" cy="0" r="${size}" fill="none" stroke="${red}" stroke-width="${width}"/>`
  const bolt = path('M-10-116H26L4-89H20L-23-58L-8-83H-26Z',red)
  const star='M0-15L4-5L16-4L8 4L10 16L0 10L-10 16L-8 4L-16-4L-4-5Z'
  return group(tr(x,y,angle,r/165),ring(155,9)+ring(140,3)
    +bolt+group(tr(-69,-80),path(star,red))+group(tr(69,-80),path(star,red))
    +rect(-177,-45,354,90,red)+ink(stamp,-158,-29,316,58,'#fffbef')
    +ink('LOCALLY',-91,65,182,36,red,'Mono')+line(-49,119,49,119,red,4))
}
function slip(f) {
  const width=834,height=954,base='#fffdf3'
  const tooth=Array.from({length:73},(_,i)=>[i*width/72,i%2*11])
  const d='M'+[...tooth,...tooth.toReversed().map(([x,y])=>[x,height-y])].map(p=>p.join(' ')).join(' ')+'Z'
  const dash=y=>path('M50 '+y+'H784','none','stroke="'+K+'" stroke-width="4" stroke-dasharray="15 11"')
  const results=copy.count.map((label,i)=>{
    const y=378+i*79
    const total = window.counts[i].toLocaleString('en-US')
    return row(label,55,y,54,K,'Mono',468)+row(total,776-33.6*total.length,y,56,K)
  }).join('')
  const bars=Array.from({length:95},(_,i)=>rect(71+7.3*i,753,1+((i*i*37+i*11)%6),52,K)).join('')
  const pop=[1.095,.92,1.05,.98,1.01][f-cues.stamp]??1
  return group(tr(11,15),path(d,K))+path(d,base)+ink('BYECLAUDE KIT',55,50,279,34,K,'Mono')+
    ink(copy.sample,397,50,cn?137:168,34,'#a82b0e','Mono')+
    ink(copy.receipt,53,124,464,cn?101:100,K)+dash(291)+results+dash(723)+bars+
    ink('CONTEXT KEPT. ZERO LOCK-IN.',63,846,701,43,K,'Mono')+
    (f<cues.stamp?'':seal(680,165,124*pop,'CHECKED'))
}
function checkout(f) {
  const feed=ease(seg(f,659,680))
  const age=f-cues.stamp
  const kick=[17,-11,6,-3][age]??0
  const punch=age>=0?group(tr(960,519,0,1+.1*seg(f,711,716)),
    rays(-510,-47,174,1.77,Y)+rays(510,-53,-6,1.77,Y)):''
  return rect(0,0,1920,1080,K)+path('M0 419L1344 0H1920V690L507 1080H0Z',O)
    +path('M0 0H915L0 1080ZM1920 120L1410 1080H1920Z',dot('dots'))
    +marks(104,101,P)+marks(1816,978,P)+punch
    +group(tr(958,537+(1-feed)*1045+kick,-3+(1-feed)*12)+' translate(-417 -477)',slip(f))
    +(f<681?'':tape(copy.private[0],58,741,cn?349:458,106,-7,Y,K,'Poster'))
    +(f<691?'':tape(copy.private[1],1449,216,cn?402:398,106,6,P,K,'Poster'))
}
function outro(f) {
  return rect(0,0,1920,1080,O)+path('M0 0H906L0 513ZM1920 212L1257 992H1920Z',dot('dots'))
    +path('M-18 205L590 115L687 798L-18 903Z',P)+burst(337,448,522,1)
    +tape('#DeClaude',96,676,490,116,-6,K,P,'Sans')
    +ink('ByeClaude Kit',709,194,1117,218,K)
    +group(tr(735,468,-3),ripped(891,113,Y)+ink(copy.cta,43,20,796,73,K,'Sans'))
    +rect(704,637,1124,162,K,82)+typeIn(f,cmd.end,770,748,87,1012,P,Y,'',900)
    +rect(0,854,1920,226,K)
    +ink(copy.local,92,893,cn?730:793,46,P,'Sans',760)
    +row('github.com/cookiesheep/byeclaude-kit',936,937,45,Y,'Mono',902)
    +row(copy.credit,91,1021,43,P,'Sans',1733,660)
}
function frame(f) {
  const scenes=[intro,challenge,reply,move,resume,audit,checkout,outro]
  const index=cues.cuts.findLastIndex(n=>n<=f)
  return scenes[index](f)
}
window.render = t => {
  const f=Math.round(t*cues.fps)%cues.frames
  if (f>=894) {
    // A torn edge peels the last print off the workbench to reveal the opening shot.
    const x=ease(seg(f,893,899))*2540-351
    const r=random(341)
    const wave=Array.from({length:104},(_,i)=>[x+i*2.8+35*r(),i*11])
    const d='M-160-100L'+wave.map(x=>x.join(' ')).join(' ')+'L-160 1180Z'
    plate(outro(893)+group(tr(16,0),path(d,P))+`<defs><clipPath id="peel">${path(d,P)}</clipPath></defs><g clip-path="url(#peel)">${intro(0)}</g>`)
  } else plate(frame(f))
  return f
}
