'use strict'
// Each card has its own print grid, shared type, drawing tools and real demo totals.
function split() {
  const r=random(1153)
  const edge=Array.from({length:77},(_,i)=>[Math.round(693-1.18*i+38*r()),i*12])
  const d='M0 0L'+edge.map(v=>v.join(' ')).join(' ')+'H0Z'
  const a=cn?['我的电脑，','我做主。','检查之前，先问我。','想换工具，','舍不得对话？','会话和配置可以带走。']:
    ['MY PC.','MY RULES.','ASK BEFORE YOU CHECK.','Leaving Claude?','Keep your chats.','Bring your skills and MCP, too.']
  const b=cn?['一条命令','带走。','保留原件 · 可回退','10 秒内完成一次演示迁移¹','¹ 单个测试会话，已安装 CLI，耗时因项目而异。']:
    ['1-COMMAND','CLEAN EXIT','Keep originals · Roll back','Under 10s in one local demo¹','¹ One test thread. Installed CLI. Times vary.']
  return rect(0,0,1600,900,O)+path('M1066 0H1600V405L1277 66ZM1600 692L1281 898H1600Z',dot('dots'))
    +group(tr(14,0),path(d,P))+path(d,K)+path('M0 0H327L0 87ZM0 775L108 900H0Z',dot('dial'))
    +group(tr(58,92,-5),ink(a[0],0,0,cn?386:328,cn?85:108,P)+ink(a[1],0,127,cn?341:351,cn?104:133,O))
    +group(tr(487,146,7),ripped(164,176,P)+burst(82,81,147))
    +tape(a[2],50,393,554,79,-4,P,K,'Mono')
    +ink(a[3],55,510,cn?423:481,cn?68:60,P,'Sans')
    +ink(a[4],55,606,cn?396:489,cn?71:73,P,'Sans')
    +row(a[5],56,781,40,Y,'Sans',531,740)
    +flightCase(1373,271,1.055,8)
    +group(tr(749,85,-3),ink(b[0],0,0,cn?356:379,cn?91:95)+ink(b[1],0,120,cn?326:377,cn?133:122))
    +path('M576 552L665 543L661 505L735 568L672 637L668 596L581 605Z',Y,'stroke="'+K+'" stroke-width="8"')
    +rect(753,445,791,112,K,7)+ink('npx byeclaude-kit',792,472,672,61,P,'Mono')+rect(1487,468,28,67,Y)
    +row(b[2],760,632,48,K,'Sans',775,865)
    +row(b[3],760,696,43,K,'Sans',767,750)
    +row(b[4],760,748,30,K,'Sans',785,680)
    +rect(0,825,1600,75,P)+row('ByeClaude Kit',54,879,44,K,'Sans',427,890)
    +row('Codex   /   OpenCode   /   Gemini CLI   /   Cursor',530,878,38,K,'Mono',1017)
}
function magnifier() {
  const glass=point(0,0,168,K)+point(0,0,151,P)+point(0,0,138,K)
    +point(0,0,126,dot('dust'))+rect(-80,-61,160,139,P,3)
    +rect(-80,-61,84,12,O)+rect(-80,-76,72,17,O)
    +rect(-60,-23,118,12,K)+rect(-60,7,83,12,K)+rect(-60,36,101,12,K)
    +group(tr(75,51),point(0,0,65,K)+point(0,0,55,Y)+group(tr(-40,8,-31),tick(1,2).replaceAll(Y,K)))
  return group(tr(0,0,-16),
    path('M-48 127H48L51 340L30 367H-24L-53 345Z',K,'stroke="'+P+'" stroke-width="10"')+
    rect(-35,183,71,16,Y)+rect(-35,211,71,14,Y)+glass)
}
function auditCard() {
  const labels=cn?['桌面端模块残留','本地工作进程启动记录','遥测与自定义网关配置','可疑的隐藏指令','疑似明文凭证']:
    ['Desktop module files','Worker startup logs','Telemetry & gateway settings','Suspicious instructions','Possible plaintext secrets']
  const rows=labels.map((s,i)=>group(tr(775,176+i*104),
    rect(0,0,69,64,K)+ink('0'+(i+1),11,15,46,34,Y,'Mono')+row(s,93,48,47,K,'Sans',651,802)
    +line(0,83,746,83,K,2))).join('')
  return rect(0,0,1600,900,O)+path('M0 0H291L0 67ZM0 537L636 325L626 869L0 725Z',dot('dots'))
    +group(tr(56,79,-4),ink(cn?'桌面端':'DESKTOP',0,0,cn?362:495,cn?115:117)+
      ink(cn?'本机自查':'AUDIT.',0,150,cn?553:472,cn?134:156))
    +group(tr(371,539,47,.83),magnifier())+rays(190,478,194,.85)
    +group(tr(704,-10,0),ripped(956,954,P,14))
    +tape(cn?'离线 / 只读':'OFFLINE / READ-ONLY',768,60,cn?347:499,79,-2,K,P,'Mono')
    +row('ByeClaude Kit',1300,106,33,K,'Sans',215,893)
    +rows+rect(0,720,1600,180,K)
    +ink('npx byeclaude-kit audit',69,758,cn?722:730,59,P,'Mono')
    +rect(816,756,30,66,Y)
    +row(cn?'发现文件，不能证明数据外传。':'Files alone can’t prove a transfer.',920,786,37,Y,'Sans',634,730)
    +row(cn?'没发现，也不能排除过去发生过。':'A clean result can’t rule out past activity.',920,848,35,P,'Sans',634,680)
}
function showcase() {
  return rect(0,0,1200,1350,K)+path('M0 0H819L0 482ZM1200 821V1350H368Z',dot('dial'))
    +path('M0 888L1200 414V836L0 1200Z',O)+path('M2 872L1200 398V842L0 1204Z',dot('dots'))
    +marks(68,68,P)+marks(1130,1282,P)
    +group(tr(585,651,-8,1.045)+' translate(-417 -477)',slip(745))
    +tape('#DeClaude',636,44,481,98,5,Y,K,'Sans')
    +group(tr(69,1227,-2.9),ripped(1029,115,Y)+ink('WHAT DID YOU TAKE WITH YOU?',38,20,957,76,K))
}
function social() {
  return rect(0,0,1280,640,O)+path('M0 0H510L0 278ZM1280 299V640H805Z',dot('dots'))
    +group(tr(92,188,-9),ripped(272,289,P,5)+burst(130,134,244))
    +group(tr(424,162,-3),ink('BYE,',0,0,268,119)+rays(283,69,-10,.77)
      +ink('CLAUDE.',1,146,408,120))
    +flightCase(1048,349,.754,-6)+tape('MY PC. ASK FIRST.',411,459,484,74,-3,K,P,'Sans')
    +row('ByeClaude Kit',426,103,43,K,'Sans',304,880)+row('/  MIT',779,102,36,K)
}
function cover() {
  return openingPlate(115)
}
window.cards=[
  ['x-before-after-1600x900-'+lang,1600,900,split],
  ['x-desktop-audit-1600x900-'+lang,1600,900,auditCard],
  ['cover-'+lang,1920,1080,cover],
  ['x-counterpunch-1920x1080-'+lang,1920,1080,()=>challenge(156,true)],
  ...(cn?[]:[['x-receipt-showcase-1200x1350',1200,1350,showcase],['github-social-preview-1280x640',1280,640,social],
    ['x-receipt-showcase-1200x1500',1200,1500,()=>rect(0,0,1200,1500,K)+group(tr(0,75),showcase())]]),
]
window.card=name=>{
  const [,w,h,draw]=window.cards.find(([file])=>file===name)
  plate(draw(),w,h)
}
