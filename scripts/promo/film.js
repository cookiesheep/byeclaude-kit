'use strict'
function terminal(x,y,w,h,label,tag,theme='ink') {
  const classic=theme==='warm'
  const color = classic?'#292823':K
  const dots = [0,1,2].map(i=>point(46+32*i,54,9,classic?'#b6ad9c':i?P:O)).join('')
  return group(tr(x,y),(theme!=='ink'?'':rect(13,14,w,h,O,7))+rect(0,0,w,h,color,classic?36:9)
    +dots+row(label,161,69,42,P,'Mono',w-443)+row(tag,w-260,68,38,classic?'#d7c8ae':Y,'Mono',230)
    +line(0,105,w,105,classic?'#575551':'#635f53',3))
}
function fault(f,y,start,step,warm=false) {
  const white=warm?W:P, accent=warm?'#ff936f':O
  return [['FAIL cart.test.js',accent],[copy.expected,white],[copy.ruled,white],[copy.read,warm?'#efca92':Y]].map(([s,col],i)=>
    f<start+i*step?'':row(s,153,y+i*87,59,col,'Mono',811)).join('')
}
function penalty(s,i,f) {
  const n=f-cues.warnings[i]
  if (n<0) return ''
  const [x,y,w,a]=[[791,362,1310,-4.2],[974,589,1718,1.85],[1015,829,1596,-3.1]][i]
  const h=182
  const sign=i!==2?path('M-43-25L-21-48 0-21 29-46 48-22 20 2 44 30 21 49-3 24-31 46-48 23-24 0Z',O):
    path('M0-57L60 45H-60Z',O)+rect(-7,-23,14,37,K,4)+point(0,27,8,K)
  const size=[1.045,.976,1.014,.995][n]??1
  const bevel=group(tr(-w/2,-h/2),ripped(w,h,O,9)+rect(11,10,w-22,h-20,K)
    +group(tr(110,92),sign)+line(195,34,195,148,O,5)
    +ink(s,231,40,w-277,103,O))
  return group(tr(x,y,a+(n===0?2:0),size),bevel)
}
function ultimatum(f) {
  const hit=[1.04,.985,1.012][f-96]??1
  return group(tr(955,129,-.35,hit),
    ink('ANTHROPIC,',-872,-73,1000,155,K)
    +group(tr(176,-71,-1.85),ripped(693,164,Y,9)+ink(copy.enough,37,16,617,131,K))
    +underline(-865,80,726,O))
}
// Keep the Desktop test distinct from the coding demo behind the first cut.
function desktopPanel() {
  return rect(72,335,942,544,dot('dust'))+
    group(tr(543,617,-6),rect(-209,-164,418,289,P,19)+rect(-188,-142,376,225,K,6)
      +path('M-43 117H43L57 166H112V186H-112V166H-57Z',P)
      +point(0,103,8,K)+ink('?',-49,-119,98,176,Y))
}
function openingPlate(f) {
  const protest=f>=96
  const desktop=f>=cues.warnings[0]
  const lines=[rect(0,0,1920,1080,W),terminal(72,227,942,693,desktop?'Claude Desktop':copy.task,'','warm'),
    desktop ? desktopPanel() : row('$ npm test',137,422,63,W)+fault(f,512,10,4,true),
    ink(desktop?'Claude':copy.opener[0],1162,385,cn?510:576,cn?118:121,K,'Book'),
    ink(desktop?(cn?'桌面端':'Desktop'):copy.opener[1],1140,551,cn?590:670,cn?128:111,K,'Book'),
    group(tr(1551,293,0,5.5)+' translate(-12 -10)',art.star.replace(O,'#ca6842'))]
  if (!desktop && (f%24)<15) lines.push(rect(153,818,31,60,'#efca92'))
  lines.push(copy.warnings.map((s,i)=>penalty(s,i,f)).join(''))
  if (protest) lines.push(ultimatum(f))
  else if (desktop) lines.push(ink(copy.question,88,56,cn?1420:1660,122,K)+underline(91,189,570,O))
  lines.push(ink(desktop?copy.test:'CLAUDE CODE   /   '+copy.demo,84,985,desktop?875:503,44,'#393530','Mono'))
  if (protest) lines.push(ink('#DeClaude',1027,982,295,48,K,'Sans'),
    rect(1360,978,5,59,O),ink('ByeClaude Kit',1404,979,432,51,K,'Sans'))
  return lines.join('')
}
function intro(f) {
  // Printed on the opening frame for native players and again on the third warning.
  if (f<10) return openingPlate(115)
  const warm=openingPlate(f)
  if (f<130) return warm
  const u=seg(f,129,135)**2
  return warm+fist(2330-1219*u,1180-642*u,1.39+u*.62,-42+u*10,1)
}
function counterpunch(f) {
  const age=f-cues.drop
  const u=seg(age,1,10)
  const x=1032,y=455
  const width=age<2?655:685+u*1759
  const r=random(73)
  const jagged=Array.from({length:72},(_,i)=>{
    const t=i*Math.PI/36
    const distance=width*(.68+(i%2?.24:0)+r()*.22)
    return [x+Math.cos(t)*distance*1.14,y+Math.sin(t)*distance*.82]
  })
  const d='M'+jagged.map(p=>p.join(' ')).join(' ')+'Z'
  const rip='<defs><clipPath id="tear">'+path(d,K)+'</clipPath></defs>'
  const kick=[1,1,1.03,.968,.945,.95,.94,.9,.86,.84,.81][age]??.81
  const cx=x+127*u
  return openingPlate(115)+rip+group(tr(x,y,0,1.044)+' translate(-1032 -455)',path(d,P))
    +'<g clip-path="url(#tear)">'+rect(0,0,1920,1080,O)
    +path('M0 0H761L0 430ZM1920 1080H850L1920 355Z',dot('dots'))
    +pressure(807,164,910,K,28)+pressure(807,164,774,Y,13)
    +pressure(807,164,567,P,84)+'</g>'
    +chips(868,298,age,736)+fist(cx,y+134+68*u,1.97*kick,-34-6*u,1-u*.64)
}
function challenge(f,poster=false) {
  if (f<143) return counterpunch(f)
  const age=f-143
  const kick=[1.05,.981,1.014,.99][age]??1
  const typeface=poster?group(tr(83,135,-3),
    ink('ANTHROPIC,',0,0,1008,186)+
    group(tr(-14,202,1),ripped(1047,265,K)+
      ink(cn?'别 碰':'HANDS OFF',38,27,971,211,Y))+
    ink(cn?'我的电脑。':'MY PC.',10,519,1013,235)+
    underline(12,774,982,P)+
    row('ByeClaude Kit',11,915,70,K,'Sans',525)+
    tape('#DeClaude',581,842,420,111,2,K,P,'Sans')):
    group(tr(85,155,-3),
    ink(copy.challenge[0],0,0,1004,203)+
    ink(copy.challenge[1],0,244,cn?812:997,229)+
    ink(copy.challenge[2],0,518,cn?918:1018,cn?256:253)+
    underline(5,808,997,P))
  const cx=1553
  const strike=group(tr(cx,474,-11,kick)+' scale(.61 1)',
    pressure(0,-146,561,K,33)+pressure(0,-146,464,Y,33)+
    path('M-305 35L-481 117L-458 154ZM-123-350L-177-563L-124-532ZM203-260L423-444L457-375Z',P))
  return rect(0,0,1920,1080,O)+path('M-2 0H743L-2 196ZM1920 420L1019 1081H1920Z',dot('dots'))
    +(poster?'':marks(105,1016,K))+strike+fist(cx,477+7*(1-ease(seg(age,0,12))),kick*1.302,-16)
    +typeface
    +group(tr(1389,753,-9),ripped(274,259,P)+burst(135,116,249,3,seg(age,-1,6)))
}
function reply(f) {
  const scale=[1.036,.986,1.014,.996][f-180]??1
  return rect(0,0,1920,1080,K)+path('M0 0H739L0 224ZM1920 1080H1170L1920 767Z',dot('dial'))
    +group(tr(960,538,-3,scale),ink(copy.reply[0],-778,-411,cn?1187:1240,cn?314:310,P)+
      rays(cn?488:541,-265,-10,1.44,Y)+ink(copy.reply[1],-782,-39,cn?1548:1570,cn?339:322,Y)
      +(f<F(4)?'':underline(-770,cn?357:335,1547*ease(seg(f,F(4)-1,F(4)+7)),O)))
    +marks(1820,90,P)+marks(94,982,P)
}
function item(n,x,y,light=false) {
  const fg=light?P:K
  return group(tr(x,y),rect(0,0,143,96,light?Y:K)+ink('0'+n,33,18,77,60,light?K:P,'Mono')+
    ink('/ 03',170,30,124,43,fg,'Mono')+line(325,51,721,51,fg,5))
}
function tick(x,y,active=true) {
  return group(tr(x,y),path('M0 22L12 10L24 22L48-4L59 7L24 45Z',active?Y:P))
}
function entries(f,labels,start,y,gap,step) {
  return labels.map((s,i)=>f<start+i*step?'':tick(151,y+i*gap-41)+row(s,237,y+i*gap,58,P,'Mono',724)).join('')
}
function routes(f) {
  if (f<cues.stickers[0]) return ''
  return group(tr(0,881),rect(0,0,1920,199,K)
    +row(copy.sessions,87,80,46,Y,'Mono')+row('→ Codex · OpenCode',87,152,56,P,'Sans',718,790)
    +line(845,42,845,159,P,3)
    +row(copy.config,898,80,46,Y,'Mono')+row('→ Codex · Gemini CLI · Cursor',898,152,56,P,'Sans',951,790)
    +(f<cues.destinations?'':line(87,184,87+1710*ease(seg(f,cues.destinations,cues.destinations+8)),184,O,7)))
}
function move(f) {
  const swing=4*Math.sin((f-225)*.13)*Math.exp(-(f-225)/70)
  const fall=90*(1-ease(seg(f,225,236)))
  const kick=cues.stickers.reduce((acc,q)=>acc+([15,-9,4][f-q]??0),0)
  return rect(0,0,1920,1080,P)
    +path('M1077-1H1921V1080H1106L1037 540Z',O)
    +path('M1069 0H1471L1069 336ZM1920 380L1076 932H1920Z',dot('dots'))
    +item(1,89,66)
    +ink(copy.take.join(cn?'':' '),86,224,909,cn?107:135)
    +rect(83,417,910,395,K,12)+typeIn(f,cmd.move,137,514,68,825,P,Y)
    +entries(f,copy.moving,279,609,74,14)
    +flightCase(1480,592-fall+kick,2.27,6+swing,f)
    +routes(f)
}
function resume(f) {
  const reveal=f>=cmd.resume.enter
  const title=copy.resume
  return rect(0,0,1920,1080,P)+path('M1919 0H1478L1920 271ZM0 784L578 1080H0Z',dot('dots'))+
    terminal(86,120,914,828,reveal?copy.task:'Codex',copy.live)
    +typeIn(f,cmd.resume,153,330,71,776,Y,P)
    +(reveal?row('$ npm test',153,434,58,P):'')+fault(f,524,414,7)
    +(f<450?'':typeIn(f,{text:copy.draft,start:457,step:4},153,887,57,791,Y,P,'> ',540))
    +item(2,1086,118)+group(tr(1084,283,-2),
      ink(title[0],0,0,cn?701:662,cn?141:171)+
      ink(title[1],0,cn?181:206,cn?700:750,cn?144:137))
    +(f<426?'':group(tr(1076,699,-3),
      ripped(726,218,Y)+ink(copy.point[0],37,23,cn?411:650,73,K,'Sans')+ink(copy.point[1],37,120,cn?514:559,73,K,'Sans')))
}
function audit(f) {
  const rev=f>=cmd.revert.start
  return rect(0,0,1920,1080,O)+path('M0 0H880L0 405ZM1920 650L1231 1080H1920Z',dot('dots'))
    +rect(102,165,902,768,P,10)+terminal(86,148,902,768,rev?'Rollback':'Audit',copy.live,'audit')
    +typeIn(f,cmd.audit,147,365,64,789,Y,P)+entries(f,copy.check,559,471,88,8)
    +line(141,697,932,697,P,3)
    +(rev?typeIn(f,cmd.revert,148,789,63,782,Y,P)
      +(f<cmd.revert.enter-2?'':row('--id ID --dry-run',216,866,52,P)):
      row(copy.readonly,145,827,52,Y,'Mono',760))
    +item(3,1080,140)+group(tr(1083,307,-3),ink(copy.audit[0],0,0,cn?722:572,cn?146:181)+
      ink(copy.audit[1],0,208,cn?700:733,cn?146:166))
    +(f<577?'':group(tr(1093,761,-3),ripped(718,165,K)+ink(copy.optional,30,19,186,42,Y,'Mono')
      +ink('MITNC-1.1 / ClaudeBot',32,82,641,53,P,'Mono')))
}
