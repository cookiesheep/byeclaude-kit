import { cn, en, get, icon, lang, source, t } from './ui.js'
import { evidence, method } from './evidence.js'
import { dashboard } from './dashboard.js'
import { studio } from './studio.js'

const current = location.pathname.replace(/\/$/, '') || '/'
const prefer = /^zh/i.test(navigator.language) ? cn : en
const forced = new URL(location.href).searchParams.get('lang')
try { document.documentElement.lang = localStorage.getItem('language') ?? prefer }
catch { document.documentElement.lang = prefer }
if (forced === cn || forced === en) document.documentElement.lang = forced
const section = current.startsWith('/repo/') ? '/' : current
const links = [['/',t('Overview','概览')],['/receipt',t('Receipt studio','小票工作室')],['/method',t('Methodology','数据说明')]]
get('skip').textContent = t('Skip to content','跳转到正文')
get('nav').innerHTML = `<a class="brand" href="/"><img src="/mark.svg" alt="" width="31" height="26">ByeClaude</a>
  <nav aria-label="${t('Main','主导航')}">${links.map(([href,label]) =>
    `<a href="${href}"${section === href ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
  <div class="utilities">
    <button class="link" id="translate" aria-label="${t('切换到中文','Switch to English')}">${icon('globe',16)}${t('中文','EN')}</button>
    <a class="button" href="${source}" target="_blank" rel="noopener noreferrer" aria-label="GitHub">${icon('git',17)}<span>GitHub</span>${icon('external',14)}</a>
  </div>`
get('translate').onclick = () => {
  const next = lang() === cn ? en : cn
  const url = new URL(location.href)
  try {
    localStorage.setItem('language', next)
    url.searchParams.delete('lang')
  } catch { url.searchParams.set('lang', next) }
  location.assign(url)
}
get('footer').innerHTML = `<span><img src="/mark.svg" width="19" height="16" alt=""> ByeClaude Kit</span>
  <div><a href="/v1/summary">${t('Public API','公开 API')} ${icon('external',14)}</a>
    <a href="${source}">${t('Source code','源码')} ${icon('external',14)}</a></div>`
document.title = (section === '/' ? t('Live Observatory','迁移观测站') : links.find(([href]) => href === section)?.[1] || 'Kit') + ' · ByeClaude'
if (current === '/') dashboard()
else if (current === '/receipt') studio()
else if (current === '/method') method()
else if (current.startsWith('/repo/')) void evidence(current.slice(6))
else get('main').textContent = t('Page not found','页面不存在')
