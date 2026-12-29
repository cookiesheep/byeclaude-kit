// Run from the repository root after npm run build. All browser requests are served from disk.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { caseArt, grip, crossedBurst, halftone, ink, paper } from '../../apps/api/dist/apps/observatory/src/mark.js'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const dir='scripts/promo'
const out=resolve('output/promo')
const file=(s)=>readFileSync(join(dir,s),'utf8')
const cues=JSON.parse(file('cues.json'))
const fonts=process.env.PROMO_FONTS
if (!fonts) throw Error('Set PROMO_FONTS to the local directory with the four variable font files.')
const fontFiles={Poster:join(out,'resources/Anton-Regular.ttf'),Sans:join(fonts,'Inter-VF.ttf'),
  CN:join(fonts,'NotoSansSC-VF.ttf'),Book:join(fonts,'NotoSerifSC-VF.ttf'),Mono:join(fonts,'JetBrainsMono-VF.ttf')}
const burst=crossedBurst()
const art={case:caseArt(),grip:grip(),burst,star:burst.match(/<path [^>]+>/)[0],
  hatches:halftone('case-hatch',paper)+halftone('sleeve-hatch',ink)}
const preview=[0,25,44,77,96,115,132,133,134,135,138,142,143,145,148,156,180,213,248,287,315,357,399,444,510,568,600,646,681,738,793,866]
const assets=Object.entries(fontFiles).map(([id])=>`@font-face{font-family:${id};src:url('/${id}.ttf');font-weight:${id==='Poster'?'400':id==='Mono'?'100 800':'100 900'}}`)
const html=`<!doctype html><meta charset="utf-8"><style>${assets.join('\n')}
body {background:#121211;margin:0;overflow:hidden;text-rendering:geometricPrecision;font-synthesis:none}
svg,.grain{position:absolute;left:0;top:0;display:block}.case text {font-family:Sans;font-weight:900}
</style><div id="stage"></div><canvas class="grain" id="paper" width="1920" height="1350"></canvas>`
const mode=process.argv[2]??'review'
const requested=process.argv[3]
const selected= requested ? [requested] : ['en','zh']
const hash=b=>createHash('sha256').update(b).digest('hex')
const expected='a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab'
assert.equal(hash(readFileSync(fontFiles.Poster)),expected,'Check the pinned Anton font')
const proof=existsSync(join(out,'proof/evidence.json'))?JSON.parse(readFileSync(join(out,'proof/evidence.json'))):null
const counts=['sessions','skills','mcp','memoryChars','coveredLines'].map(k=>proof?.receipt[k]??0)
assert.ok(counts.every(n=>Number.isSafeInteger(n)&&n>=0))
if (mode!=='review') {
  assert.ok(proof?.sourceUnchanged && proof?.nativeReadback?.title==='Cart total')
  assert.equal(proof.nativeReadback.turns.length,2)
  assert.ok(proof.timing.applyMs>0 && proof.timing.applyMs<10_000,'Update the timed demo caption before publishing.')
}
const languages=['en','zh']
assert.ok(selected.every(x=>languages.includes(x)))
const browser=await chromium.launch({headless:true,channel:process.env.PROMO_BROWSER||'chrome',
  args:['--force-color-profile=srgb','--hide-scrollbars','--disable-background-networking','--disable-gpu','--disable-lcd-text','--font-render-hinting=none']})
const errors=[]
async function open(lang) {
  const page=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1,locale:'en-US',timezoneId:'UTC'})
  await page.route('**/*',route=>{
    const u = new URL(route.request().url())
    if (u.origin!=='https://press.invalid') return route.abort()
    if (u.pathname==='/') return route.fulfill({contentType:'text/html',body:html})
    const face=u.pathname.slice(1,-4)
    if (!Object.hasOwn(fontFiles,face)) return route.abort()
    return route.fulfill({contentType:'font/ttf',path:fontFiles[face]})
  })
  page.on('pageerror',e=>errors.push(String(e)))
  await page.goto('https://press.invalid')
  await page.evaluate(async data=>{
    Object.assign(window,data)
    await Promise.all(['Poster','Sans','CN','Mono','Book'].map(async face=>{
      const set=await document.fonts.load(`${face==='Poster'?400:800} 160px ${face}`,'abc123中文')
      if (!set.length) throw Error('Missing font '+face)
    }))
    await document.fonts.ready
    const ruler=document.createElement('canvas').getContext('2d')
    window.inkBounds=t=>{
      const s=getComputedStyle(t)
      ruler.font=s.fontWeight+' '+s.fontSize+' '+s.fontFamily
      return ruler.measureText(t.textContent)
    }
  },{lang,cues,art,counts})
  for (const name of ['copy.js','press.js','impact.js','film.js','receipt.js','cards.js']) {
    if (name==='cards.js' && mode!=='cards') continue
    await page.addScriptTag({content:file(name)})
    assert.deepEqual(errors,[])
  }
  const cdp=await page.context().newCDPSession(page)
  const grab=async()=>Buffer.from((await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:true})).data,'base64')
  return {page,grab}
}
async function film(lang) {
  const folder=join(out,mode==='full'?'frames':'review',lang)
  mkdirSync(folder,{recursive:true})
  const {page,grab}=await open(lang)
  const seen=new Map(),data=[]
  if (mode==='proof') {
    const proofs=[0,114,135,143,155,350,521,618,733,859]
    for (const f of [...proofs,...proofs.toReversed()]) {
      await page.evaluate(f=>window.render(f/30),f)
      const png=await grab()
      if (seen.has(f)) {
        if (hash(png)!==seen.get(f)) console.log('Mismatch',lang,f)
        writeFileSync(join(folder,'second-'+f+'.png'),png)
      } else {
        seen.set(f,hash(png))
        writeFileSync(join(folder,'first-'+f+'.png'),png)
      }
    }
    await page.close()
    console.log(lang,'probe done')
    return
  }
  const todo=mode==='full'?Array.from({length:cues.frames},(_,i)=>i):
    process.argv[4]?process.argv[4].split(',').map(Number):preview
  for (const f of todo) {
    const result=await page.evaluate(({f,fps})=>{
      const actual=window.render(f/fps)
      const svg=document.querySelector('svg')
      const bad=[...svg.querySelectorAll('text')].flatMap(t=>{
        // DOM em boxes have headroom and descenders outside the printed letters.
        const m=t.getScreenCTM()
        const {actualBoundingBoxLeft:l,actualBoundingBoxRight:r,actualBoundingBoxAscent:a,actualBoundingBoxDescent:d}=window.inkBounds(t)
        const x=t.x.baseVal.numberOfItems?t.x.baseVal[0].value:0
        const y=t.y.baseVal.numberOfItems?t.y.baseVal[0].value:0
        const pts=[[x-l,y-a],[x-l,y+d],[x+r,y-a],[x+r,y+d]].map(([x,y])=>new DOMPoint(x,y).matrixTransform(m))
        const b={x:Math.min(...pts.map(p=>p.x)),right:Math.max(...pts.map(p=>p.x)),y:Math.min(...pts.map(p=>p.y)),bottom:Math.max(...pts.map(p=>p.y))}
        return b.x<0||b.right>1920||b.y<0||b.bottom>1080?[t.textContent]:[]
      })
      return {actual,bad,content:svg.outerHTML}
    },{f,fps:cues.fps})
    assert.equal(result.actual,f)
    const id=hash(result.content)
    if (!seen.has(id)) seen.set(id,await grab())
    const png=seen.get(id)
    const name='f'+String(f).padStart(4,'0')+'.png'
    writeFileSync(join(folder,name),png)
    data.push({f,sha256:hash(png),overflow:result.bad})
    if (mode==='full' && f%150===149) console.log(lang,f+1,'frames')
  }
  if (mode==='full') {
    const bad=data.filter(x=>x.overflow.length && (x.f<660 || x.f>680))
    assert.deepEqual(bad.slice(0,3),[],'Unexpected clipped text: '+JSON.stringify(bad.slice(0,3)))
    assert.equal(data[0].sha256,data.at(-1).sha256,'Loop does not join')
    writeFileSync(join(folder,'frames.json'),JSON.stringify(data,null,1))
    for (const f of [0,114,135,143,155,350,521,618,733,859]) {
      await page.evaluate(f=>window.render(f/30),f)
      assert.equal(hash(await grab()),data[f].sha256,'Non-deterministic redraw at '+f)
    }
  }
  console.log(lang,mode,data.length,'frames,',seen.size,'unique plates. Inspect cropped transitions:',[...new Set(data.flatMap(x=>x.overflow))])
  await page.close()
}
async function cards(lang) {
  const {page,grab}=await open(lang)
  mkdirSync(join(out,'cards'),{recursive:true})
  const list=await page.evaluate(()=>window.cards.map(x=>x.slice(0,3)))
  for (const [file,width,height] of list) {
    await page.setViewportSize({width,height})
    await page.evaluate(file=>window.card(file),file)
    const png=await grab()
    assert.equal(png.readUInt32BE(16),width)
    assert.equal(png.readUInt32BE(20),height)
    writeFileSync(join(out,'cards',file+'.png'),png)
    console.log(file,png.length)
  }
  await page.close()
}
try {
  assert.ok(['review','cards','full','proof'].includes(mode))
  await Promise.all(selected.map(mode==='cards'?cards:film))
  assert.deepEqual(errors,[])
} finally {await browser.close()}
