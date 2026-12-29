// Only deterministic, self-contained paths, text and shapes are published to GitHub.
import { readFileSync, writeFileSync } from 'node:fs'
import { exitMark, knockoutWidth } from '../packages/cli/dist/cli/src/receipt.js'
import {
  caseArt, crossedBurst, exitPrint, grip, halftone, ink, mono, paper, torn, typeset, vermilion, yellow,
} from '../apps/api/dist/apps/observatory/src/mark.js'

const white = '#f6f5f1'
const hot = '#ff7049'
const mint = '#78d7b0'
const ground = '#0e0f11'
const sans = "'Segoe UI',Arial,'Liberation Sans',sans-serif"
const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const text = (x, y, label, size, color = white, weight = 600, face = mono, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" font-family="${face}" text-anchor="${anchor}">${escape(label)}</text>`
const logo = (x, y, scale) => `<g transform="translate(${x} ${y}) scale(${scale})">${exitMark.map((shape,i) => {
  const knockout = i === 0 ? '' : ' paint-order="stroke" stroke-linejoin="round" stroke="' + paper + '" stroke-width="' + knockoutWidth + '"'
  return `<path d="M${shape.map(p=>p.join(' ')).join(' ')}Z" fill="${i===0?vermilion:ink}"${knockout}/>`
}).join('')}</g>`
const svg = (w,h,title,content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" fill="none" role="img">
<title>${escape(title)}</title>
${content}
</svg>\n`

// Condensed display lettering on a 68 × 100 grid, independent of the SVG viewer's fonts.
const display = {
  B: 'M1 0H39Q66 0 66 23V27Q66 43 53 47Q68 50 68 68V74Q68 100 41 100H1ZM26 19V39H34Q41 39 41 30V27Q41 19 34 19ZM26 58V81H35Q43 81 43 72V67Q43 58 35 58Z',
  Y: 'M-1 0H26L35 38L44 0H70L47 64V100H21V64Z',
  E: 'M1 0H66V22H27V38H62V60H27V78H66V100H1Z',
  C: 'M67 42H41V28Q41 20 34 20Q27 20 27 29V72Q27 80 34 80Q41 80 41 72V57H67V70Q67 101 34 101Q1 101 1 70V30Q1-1 34-1Q67-1 67 30Z',
  L: 'M2 0H28V77H65V100H2Z',
  A: 'M-2 100L16 0H53L71 100H44L42 84H26L24 100ZM28 64H40L34 20Z',
  U: 'M1 0H27V71Q27 80 34 80Q41 80 41 71V0H67V70Q67 101 34 101Q1 101 1 70Z',
  D: 'M1 0H36Q67 0 67 30V70Q67 100 36 100H1ZM27 21V79H33Q41 79 41 69V31Q41 21 33 21Z',
  '!':'M18 0H50L45 69H23ZM21 76H47V100H21Z',
  ',':'M6 73H30V95L20 110H5L13 95H6Z',
  '.':'M6 76H30V100H6Z',
}
function headline(label,x,y,height,width,color) {
  const step = 72
  return `<g transform="translate(${x} ${y}) scale(${width/(label.length*step-5)} ${height/100})" fill="${color}" fill-rule="evenodd">${[...label].map((ch,i)=>`<path transform="translate(${i*step})" d="${display[ch]}"/>`).join('')}</g>`
}

const letter = (x, y, label, size, c, w = 850) => `<text x="${x}" y="${y}" font-family="${mono}" font-size="${size}" font-weight="${w}" fill="${c}">${label}</text>`
function banner() {
  return svg(1200,464,'ByeClaude Kit · Bye, Claude. My PC. Ask first. Sessions to Codex or OpenCode. Configuration to Codex, Gemini CLI or Cursor.',`
 <rect width="1200" height="464" fill="${vermilion}"/>
 ${halftone('sleeve-hatch',ink)}${halftone('case-hatch',paper)}
 <path d="M0 12L234 0 0 291ZM1200 83L1200 399L736 399Z" fill="url(#sleeve-hatch)" opacity=".43"/>
 <g transform="translate(43 21)">
   <path fill="${ink}" d="M0 0H224V34H0Z"/>${letter(11,25,'BYECLAUDE KIT',23,vermilion)}
   <path fill="${vermilion}" d="M194 9l9 8-9 8h6l9-8-9-8zm12 16h11v3h-11z"/>
 </g>
 ${letter(291,46,'#DeClaude',21,ink)}
 <path fill="${paper}" d="M0 107L284 61L329 366L0 400Z"/>
 <g transform="translate(28 118) scale(9.85)">${crossedBurst()}</g>
 <g transform="translate(61 321) rotate(4)">
   ${torn(212,40,ink)}
   ${letter(39,27,'ANTHROPIC',25,paper)}
 </g>
 <g transform="translate(349 75) rotate(-3)">
   ${headline('BYE,',0,0,95,303,ink)}
   <g transform="translate(272 19)">
     <path d="M0 30L120 23 12 45ZM2 12L114-18L18-3ZM5 55L109 79L13 71Z" fill="${ink}"/>
   </g>
   ${headline('CLAUDE.',0,117,109,474,ink)}
 </g>
 <g transform="translate(337 328) rotate(-4)">
  ${torn(458,56,ink)}
  ${typeset(229,40,'MY PC. ASK FIRST.',39,paper)}
 </g>
 <g transform="translate(1009 246) rotate(9)">
    <path d="M-218-53h41m-58 23h60m-37 23h36" stroke="${ink}" stroke-width="6"/>
    ${caseArt()}${grip()}
 </g>
 <path d="M0 404L1200 391V464H0Z" fill="${ink}"/>
 <path stroke="${paper}" stroke-width="1.5" d="M495 418v30" opacity=".65"/>
 ${letter(42,442,'SESSIONS',22,yellow)}${letter(177,442,'Codex / OpenCode',24,paper)}
 ${letter(570,442,'CONFIG',22,yellow)}${letter(698,442,'Codex / Gemini CLI / Cursor',24,paper)}
`)
}

// The card is a dated public sample. No example data is bundled in the app or CLI.
function observatory() {
  const snap = JSON.parse(readFileSync('docs/observatory-sample.json','utf8'))
  const repos = snap.repositories
  const stars = repos.reduce((sum,r)=>sum+r.stars,0)
  const fmt = value => value.toLocaleString('en-US')
  const muted = '#b4b9bf'
  const blue = '#8ab8ff'
  const when = new Date(snap.lastScan).toISOString().slice(0,16).replace('T',' ')+' UTC'
  const pane = (x,y,w,h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="13" fill="#161719" stroke="#38393c"/>`
  const rule = (x,y,w) => `<path d="M${x} ${y}h${w}" stroke="#35373b"/>`
  const pin = (x,y,ink) => `<circle cx="${x}" cy="${y}" r="5" fill="${ink}"/>`
  const metrics = [
    [hot,'Verified repositories',repos.length,fmt(stars)+' stars','GitHub · License checked','M2 20V5l3-3h15v20H5l-3-2v-1l3-3h15M8 7h7M8 11h4'],
    [mint,'Sessions migrated',snap.sessions,fmt(snap.skills)+' skills','Voluntary reports','M2 3H22V17H9L4 22V17H2ZM7 9H9M12 9H14M17 9H19'],
    [blue,'ClaudeBot blocks',snap.blocks,'','Signed by sites · UA + IP','M12 1 21 5V13L17 19L12 22L7 19L3 13V5ZM8 11H16'],
  ].map(([color,label,n,extra,source,glyph],i)=>{
    const x = 32+i*384
    return pane(x,115,368,153)+
      `<path d="${glyph}" transform="translate(${x+21} 134)" stroke="${color}" stroke-width="2"/>`+
      text(x+57,153,label,22,white,600,sans)+text(x+21,211,fmt(n),48)+
      text(x+41+29*fmt(n).length,207,extra,20,muted,500,sans)+
      pin(x+27,241,color)+text(x+43,247,source,18,muted,500,sans)
  }).join('')
  const languages = Object.entries(Object.groupBy(repos,r=>r.language ?? 'Unknown'))
    .map(([label,list])=>[label,list.length])
    .sort(([a,n],[b,m])=>m-n || (a<b?-1:a>b?1:0)).slice(0,4)
  const remaining = repos.length-languages.reduce((sum,[,n])=>sum+n,0)
  if (remaining) languages.push(['Other',remaining])
  const colors = ['#f19a60','#b29bf2','#59b5cc','#edcf53','#858c98']
  let x = 825
  const bars = languages.map(([language,count],i)=>{
    const w = count/repos.length*320
    const y = 397+i*35
    const block = `<rect x="${x}" y="351" width="${w-2}" height="11" fill="${colors[i]}"/>`
    x += w
    return block+pin(830,y-6,colors[i])+text(847,y,language,19,white,500,sans)+text(1050,y,count,19,white,600,mono,'end')+
      text(1143,y,(100*count/repos.length).toFixed(1)+'%',17,muted,500,mono,'end')
  }).join('')
  const list = repos.slice(0,4).map(({repo,language,stars},i)=>{
    const y = 388+i*46
    return rule(54,y-29,702)+text(56,y,repo,19,white,600)+pin(535,y-6,colors[languages.findIndex(([l])=>l===language)] ?? muted)+
      text(551,y,language,18,muted,500,sans)+text(752,y,fmt(stars),19,white,500,mono,'end')
  }).join('')
  return svg(1200,590,'ByeClaude Live Observatory · Local sample · '+when,`
    <rect width="1200" height="590" fill="${ground}"/>
    ${logo(33,32,1.9)}${text(94,66,'Live Observatory',38,white,700,sans)}
    <g transform="translate(526 4) scale(.39)">${exitPrint().replace(/^<svg[^>]+>|<\/svg>$/g,'')}</g>
    ${text(1166,44,'LOCAL SNAPSHOT',16,mint,700,mono,'end')}
    ${text(1166,76,when,20,muted,500,mono,'end')}
    ${metrics}
    ${pane(32,286,749,274)}${text(56,330,'Verified feed',26,white,650,sans)}
    ${text(752,328,'Stars',17,muted,500,sans,'end')}${list}
    ${pane(800,286,368,274)}${text(824,330,'Top languages',26,white,650,sans)}${bars}`)
}

// Only plain labels from the fixed, reviewed JSON file may enter a vector.
function validateArtwork(content) {
  if (/<(?:script|image|foreignObject|iframe|style|a)\b|(?:href|on\w+)\s*=|url\((?!#)|NaN|undefined|<!/i.test(content)) throw Error('Unsafe generated art')
  return content
}
for (const [file,bytes] of [
  ['apps/observatory/public/mark.svg',svg(24,24,'ByeClaude Kit · Leave Claude',logo(.5,.5,.95))],
  ['docs/hero.svg',banner()],
  ['docs/observatory-card.svg',observatory()],
]) {
  validateArtwork(bytes)
  if (process.argv.includes('--check')) {
    if (readFileSync(file,'utf8')!==bytes) throw Error('Stale vector. Run npm run art and review the outputs.')
  } else writeFileSync(file,bytes)
}
