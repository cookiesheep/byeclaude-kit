import { createHash } from 'node:crypto'
import type { ArchiveMemory, ArchiveThread } from './archive-data.js'

const css = `
:root {
  color-scheme: light; --paper:#faf9f4; --ink:#222621; --mute:#586058; --line:#d5d6cc;
  --accent:#b33412; --active:#e9eadd; --mono:"Cascadia Mono","SFMono-Regular",Consolas,monospace;
  --serif:"Iowan Old Style",Baskerville,Georgia,"Songti SC","STSong",serif;
}
* { box-sizing:border-box }
body { margin:0; background:var(--paper); color:var(--ink); font:15px/1.6 "Avenir Next","Segoe UI","PingFang SC","Microsoft YaHei",sans-serif }
button, input, a { color:inherit; font:inherit }
button, a, summary { cursor:pointer; text-underline-offset:4px }
button { border:0; background:none; padding:0 }
button:hover, a:hover, summary:hover { color:var(--accent) }
:focus-visible { outline:2px solid var(--accent); outline-offset:2px }
mark { background:#ffe693; color:var(--ink) }
header { height:70px; padding:0 clamp(20px,4vw,60px); display:flex; align-items:center; gap:14px; border-bottom:1px solid var(--ink) }
header svg { width:32px; height:32px; color:var(--accent) }
header strong { font:600 24px/1 var(--serif); letter-spacing:-1px }
header small, .label, time { font:11px/1.5 var(--mono); text-transform:uppercase; letter-spacing:1.2px }
header small { margin-left:auto; color:var(--mute) }
header small::before { content:""; display:inline-block; margin-right:9px; width:7px; height:7px; background:#537459; border-radius:50% }
#language { padding-left:16px; border-left:1px solid var(--line); font-size:13px }
main { display:grid; grid-template-columns:clamp(300px,28vw,420px) 1fr; height:calc(100vh - 70px); height:calc(100dvh - 70px) }
aside { display:flex; flex-direction:column; min-height:0; padding:30px 0 0; background:#f2f2ea; border-right:1px solid var(--line) }
.search { position:relative; margin:0 22px; display:flex; align-items:center; border:1px solid #939888; background:var(--paper) }
.search svg { margin:0 10px 0 14px; width:19px; color:var(--mute); flex-shrink:0 }
.search:focus-within { border-color:var(--ink); box-shadow:0 0 0 1px var(--ink) }
.search input { min-width:0; border:0; background:none; outline:0; padding:13px 8px 13px 0; flex:1; font-size:15px }
nav { display:flex; gap:16px; margin:18px 22px 0 }
nav button { font-weight:600; color:var(--mute); font-size:14px; border-bottom:3px solid transparent; padding:4px 0 9px }
nav button[aria-pressed=true] { color:var(--ink); border-color:var(--accent) }
#list { border-top:1px solid var(--line); overflow:auto; min-height:0; flex:1 }
#list button { border-bottom:1px solid var(--line); display:block; width:100%; padding:16px 22px; text-align:left }
#list button[aria-current=true] { background:var(--active); box-shadow:4px 0 var(--accent) inset }
#list button strong, #list button span { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
#list button strong { font-size:16px; font-weight:600; letter-spacing:-.3px }
#list button span { font-size:13px; margin:2px 0 8px; color:var(--mute) }
#list button small { color:var(--mute); font:11px/1.5 var(--mono) }
#list p { padding:12px 22px; color:var(--mute) }
footer { display:flex; flex-wrap:wrap; justify-content:space-between; gap:8px; border-top:1px solid var(--line); padding:14px 22px; font-size:13px }
footer details { width:100%; max-height:16vh; overflow:auto }
footer p { margin:5px 0 }
#reader { overflow:auto; min-width:0; padding:clamp(32px,5vw,76px) clamp(26px,6vw,92px) 76px; scrollbar-gutter:stable }
article { max-width:860px; margin:auto; overflow-wrap:anywhere }
article .label { color:var(--accent); font-weight:600 }
h1 { font:400 clamp(32px,4.1vw,60px)/1.1 var(--serif); letter-spacing:-.04em; margin:14px 0 22px; text-wrap:balance }
.toolbar { display:flex; gap:16px; flex-wrap:wrap; align-items:center; border-bottom:1px solid var(--ink); padding-bottom:24px; font-size:14px }
.toolbar button, .copy { background:var(--ink); color:#fff; font-weight:600; padding:11px 19px; border-radius:3px }
.toolbar button:hover, .copy:hover { color:white; background:var(--accent) }
.toolbar time { margin-left:auto; color:var(--mute); letter-spacing:.4px }
.note { font-size:14px; color:var(--mute); margin-top:16px }
.message { border-bottom:1px solid var(--line); padding:26px 0 28px; display:grid; grid-template-columns:minmax(90px,18%) 1fr; gap:12px }
.message > div { min-width:0 }
.message b { display:block; font-weight:650; font-size:14px }
.message .human { color:var(--accent) }
.message time { display:block; font-size:11px; letter-spacing:0; color:var(--mute) }
.body { white-space:pre-wrap; margin:0; font-size:16px; line-height:1.78; tab-size:4; unicode-bidi:plaintext }
article details { margin:12px 0 0; padding:10px 14px; background:#efefe7; font-size:14px; border-radius:3px }
article details .body { margin:10px 0 0; font:13px/1.65 var(--mono) }
#alternates { margin-top:28px; background:none; padding:0 }
#alternates > summary { font-weight:600 }
#alternates .message .body { font-family:inherit; font-size:15px }
dialog { background:var(--paper); color:var(--ink); width:min(660px,94vw); padding:24px; border:1px solid var(--ink); max-height:88dvh }
dialog::backdrop { background:#11191080 }
dialog h2 { font:28px/1.2 var(--serif); margin:0 }
dialog .close { float:right; font-size:25px; line-height:1.1; margin-left:10px }
dialog textarea { color:var(--ink); resize:vertical; width:100%; height:min(46dvh,480px); margin:10px 0 15px; border:1px solid var(--line); padding:14px; font:14px/1.55 var(--mono); background:white }
#copy-status { font-size:13px; margin-left:12px }
@media (max-width:780px) {
  header { height:57px; padding:0 15px; gap:10px }
  header strong { font-size:20px }
  header small { font-size:10px; letter-spacing:0 }
  header svg { width:24px }
  #language { padding-left:10px }
  main { height:calc(100vh - 57px); height:calc(100dvh - 57px); grid-template-columns:1fr; grid-template-rows:minmax(180px,35%) 1fr }
  aside { padding-top:12px; border-right:0; border-bottom:1px solid var(--ink) }
  nav { margin:4px 16px 0 }
  nav button { font-size:13px; padding:4px 0 }
  .search { margin:0 14px }
  .search input { padding:7px 8px 7px 0; font-size:16px }
  #list button { padding:8px 16px }
  #list button strong { font-size:15px }
  #list button span { margin:0 }
  #list button small { display:none }
  footer { padding:4px 16px; font-size:12px }
  footer details { max-height:7vh }
  #reader { padding:24px 18px 40px }
  h1 { margin:10px 0 16px }
  .toolbar { padding-bottom:16px; gap:10px }
  .toolbar time { margin-left:0 }
  .message { display:block; padding:18px 0 }
  .message b, .message time { display:inline; margin-right:10px }
  .body { margin-top:8px }
}
@media (max-width:395px) { header small { font-size:0 } header small::before { margin-right:0 } }
@media print {
  main { display:block; height:auto }
  #reader { overflow:visible; padding:22px 0 }
  aside, .toolbar button, .toolbar a, #language { display:none }
}
`

const script = String.raw`
'use strict'
const byId = id => document.getElementById(id)
const { chats, memories, warnings } = JSON.parse(byId('archive').textContent)
const search = byId('search'), list = byId('list'), reader = byId('reader'), dialog = byId('dialog')
let zh = navigator.language.toLowerCase().startsWith('zh')
let notes = !chats.length, selected, query = '', page = 100, timer
const t = (en, cn) => zh ? cn : en
const status = s => zh ? ({Unanswered:'待回复', Closed:'已结束', Open:'进行中', Unknown:'状态未知', Empty:'空对话'})[s] : s
const date = time => time ? time.slice(0,10) : t('Undated','无日期')
function el(tag, text, cls) {
  const item = document.createElement(tag)
  if (text) item.textContent = text
  if (cls) item.className = cls
  return item
}
function mark(element, text) {
  const start = query && text.toLowerCase().indexOf(query)
  if (query && start >= 0) element.append(text.slice(0,start), el('mark',text.slice(start,start+query.length)), text.slice(start+query.length))
  else element.textContent = text
  return element
}
function hit(text) { return query && text.toLowerCase().includes(query) }
function* fields(item) {
  yield item.title
  if (notes) yield item.content
  else {
    yield item.summary
    for (const rows of [item.messages, item.alternate]) {
      for (const row of rows) {
        yield row.text
        for (const field of row.details) { yield field.label; yield field.text }
      }
    }
  }
}
function excerpt(item) {
  if (!query) return notes ? item.content : item.summary || item.messages.find(m => m.text)?.text || t('No text','无正文')
  for (const field of fields(item)) {
    const match = field.toLowerCase().indexOf(query)
    if (match >= 0) return (match > 32 ? '…' : '') + field.slice(Math.max(0,match-32), match + query.length + 100)
  }
}
function fold(label,text) {
  const details = el('details')
  details.open = Boolean(hit(text) || hit(label))
  details.append(mark(el('summary'),label),mark(el('div','','body'),text))
  return details
}
function message(node) {
  const row = el('section','','message'), owner = el('div'), body = el('div')
  owner.append(el('b',node.speaker === 'You' ? t('You','你') : node.speaker === 'Other' ? t('Other','其他') : node.speaker,
    node.speaker === 'You' ? 'human' : ''))
  if (node.time) owner.append(el('time',node.time.slice(0,16).replace('T',' ')))
  if (node.text) body.append(mark(el('p','','body'),node.text))
  else if (!node.details.length) body.append(el('p',t('No recoverable text','无可恢复正文'),'note'))
  for (const detail of node.details) body.append(fold(detail.label,detail.text))
  row.append(owner, body)
  return row
}
function show(item) {
  selected = item
  const article = el('article')
  reader.replaceChildren(article)
  reader.scrollTop = 0
  for (const button of list.querySelectorAll('[data-id]')) button.setAttribute('aria-current',String(item?.id === button.dataset.id))
  if (!item) {
    article.append(el('h1',t('Nothing here yet.','没有匹配的内容。')),el('p',t('Try a different search or switch collections.','试试其他关键词，或切换对话与记忆。')))
    return
  }
  const caption = notes ? (item.project ? t('Project note','项目记忆') : t('Account note','个人记忆'))
    : t('Conversation','对话') + '  /  ' + status(item.status)
  article.append(el('div',caption,'label'),mark(el('h1'),item.title))
  const actions = el('div','','toolbar')
  if (item.capsule) {
    const preview = el('button',t('Continue conversation  ↗','续聊胶囊  ↗'))
    preview.onclick = () => {
      byId('capsule').value = item.capsule
      byId('copy-status').textContent = ''
      dialog.showModal()
    }
    actions.append(preview)
  }
  const source = el('a',t('Markdown file','Markdown 文件'))
  source.href = (notes ? 'memories/' : 'conversations/') + item.id + '.md'
  actions.append(source,el('time',date(item.time)))
  article.append(actions)
  if (notes) article.append(mark(el('p','','body'),item.content))
  else {
    if (item.summary) article.append(fold(t('Exported summary','原始摘要'),item.summary))
    if (!item.messages.length) article.append(el('p',t('No messages in this export.','该导出不含消息。'),'note'))
    for (const entry of item.messages) article.append(message(entry))
    if (item.alternate.length) {
      const alternate = el('details')
      alternate.id = 'alternates'
      alternate.append(el('summary',t('Alternate messages & previous versions','其他分支与旧版本')+' · '+item.alternate.length))
      for (const entry of item.alternate) alternate.append(message(entry))
      alternate.open = Boolean(alternate.querySelector('mark'))
      article.append(alternate)
    }
  }
  const match = article.querySelector('mark')
  if (match) reader.scrollTop = Math.max(0,match.getBoundingClientRect().top - reader.getBoundingClientRect().top - 80)
}
function draw() {
  query = search.value.trim().toLowerCase()
  list.replaceChildren()
  let count = 0, first, chosen
  for (const item of notes ? memories : chats) {
    const sample = excerpt(item)
    if (sample === undefined) continue
    count++
    if (count > page) continue
    first ||= item
    if (selected === item) chosen = item
    const row = el('button')
    row.dataset.id = item.id
    row.append(mark(el('strong'),item.title), mark(el('span'),sample.slice(0,350)), el('small',
      date(item.time) + (notes ? '' : '  /  ' + item.messages.length + t(' messages',' 条消息'))))
    row.onclick = () => show(item)
    list.append(row)
  }
  if (!count) list.append(el('p',t('No results','无结果')))
  if (count > page) {
    const more = el('button',t('Show more','显示更多')+' ('+(count-page)+')')
    more.onclick = () => { const y = list.scrollTop; page += 100; draw(); list.scrollTop = y }
    list.append(more)
  }
  byId('count').textContent = count + t(' results',' 条结果')
  byId('chats').setAttribute('aria-pressed',String(!notes))
  byId('notes').setAttribute('aria-pressed',String(notes))
  show(chosen || first)
}
function labels() {
  document.documentElement.lang = zh ? 'zh-CN' : 'en'
  byId('local').textContent = t('Offline archive','离线档案')
  byId('language').textContent = t('中文','English')
  search.placeholder = t('Search full text   /','全文搜索   /')
  search.setAttribute('aria-label',search.placeholder)
  byId('chats').textContent = t('Conversations','对话')+'  '+chats.length
  byId('notes').textContent = t('Memory','记忆')+'  '+memories.length
  byId('review').textContent = t('Review memory','审阅记忆')
  byId('capsule-title').textContent = t('Continuation capsule','续聊胶囊')
  byId('notice').textContent = t('Check for sensitive details. Copy into your new chat when ready.',
    '请检查是否包含敏感信息。确认后，将胶囊复制到新对话。')
  byId('copy').textContent = t('Copy capsule','复制胶囊')
  byId('warnings').textContent = t('Import notes','导入提示')+' · '+warnings.length
  draw()
}
function refresh() { page = 100; selected = null; list.scrollTop = 0; draw() }
search.oninput = () => { clearTimeout(timer); timer = setTimeout(refresh,100) }
byId('language').onclick = () => { zh = !zh; labels() }
byId('chats').onclick = () => { notes = false; refresh() }
byId('notes').onclick = () => { notes = true; refresh() }
byId('close').onclick = () => dialog.close()
byId('copy').onclick = async () => {
  const text = byId('capsule')
  let ok = false
  try { await navigator.clipboard.writeText(text.value); ok = true }
  catch {
    text.focus(); text.select()
    try { ok = document.execCommand('copy') } catch {}
  }
  byId('copy-status').textContent = ok ? t('Copied','已复制') : t('Press Ctrl / ⌘ + C','请按 Ctrl / ⌘ + C')
}
document.addEventListener('keydown',event => {
  if (event.key === '/' && !dialog.open && document.activeElement !== search && !event.altKey && !event.metaKey && !event.ctrlKey) {
    event.preventDefault()
    search.focus()
  }
})
if (warnings.length) {
  byId('report').hidden = false
  for (const warning of warnings) byId('report').append(el('p',warning))
}
labels()
`

const hash = (text: string) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('base64')

export function renderArchive(chats: (ArchiveThread & { capsule: string })[], memories: ArchiveMemory[], warnings: string[]) {
  // Never interpolate export data into script source or HTML attributes.
  const data = JSON.stringify({ chats, memories, warnings }).replace(/[<>&\u2028\u2029]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; script-src 'sha256-${hash(script)}'; style-src 'sha256-${hash(css)}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>ByeClaude · Private archive</title>
<style>${css}</style></head>
<body>
<header><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M3 12h26v16H3zM4 7h24M7 2h18M11 18h10"/></svg>
<strong>ByeClaude</strong><small id="local"></small><button id="language"></button></header>
<main>
<aside>
<label class="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l7 7"/></svg>
<input id="search" type="search" maxlength="256" autocomplete="off" spellcheck="false"></label>
<nav><button id="chats"></button><button id="notes"></button></nav>
<div id="list"></div>
<footer><span id="count" role="status"></span><a href="MEMORY.md" id="review"></a>
<details id="report" hidden><summary id="warnings"></summary></details></footer>
</aside>
<div id="reader" tabindex="0"><noscript>Open index.md to read the archive without JavaScript.</noscript></div>
</main>
<dialog id="dialog" aria-labelledby="capsule-title">
<button id="close" class="close" aria-label="Close">×</button>
<h2 id="capsule-title"></h2><p id="notice"></p>
<textarea id="capsule" aria-labelledby="capsule-title" spellcheck="false"></textarea>
<button id="copy" class="copy"></button><span id="copy-status" role="status"></span></dialog>
<script type="application/json" id="archive">${data}</script>
<script>${script}</script>
</body></html>
`
}
