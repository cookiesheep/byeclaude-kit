import type { Inventory, Repo } from '../../api/src/github.js'
import { ago, date, escape, get, icon, number, request, t, validRepo } from './ui.js'
import { exitPrint } from './mark.js'
import { findRepository, install } from './evidence.js'

export interface Summary {
  asOf: string
  github: Inventory
  reports: { sessions: number, skills: number, batches: number }
  blocks: { count: number }
}

// A failed refresh keeps the last good snapshot, including on malformed responses.
export function validateSummary(data: Summary) {
  const { github: git, blocks, reports } = data
  const validCount = (value: number) => Number.isSafeInteger(value) && value >= 0
  const validTime = (value: string) => typeof value === 'string' && Number.isFinite(Date.parse(value))
  if (!validTime(data.asOf) || !git || !reports || !blocks ||
      ![git.repositories, git.stars, reports.skills, reports.batches, reports.sessions, blocks.count].every(validCount) ||
      (git.lastScan !== null && !validTime(git.lastScan)) ||
      !Array.isArray(git.languages) || !Array.isArray(git.latest) ||
      !git.languages.every(row => typeof row.language === 'string' && validCount(row.count)) ||
      !git.latest.every(row => typeof row.repo === 'string' && validRepo(row.repo) && validCount(row.stars) &&
        (row.language === null || typeof row.language === 'string') && validTime(row.firstSeen))) throw Error('Invalid snapshot')
  return data
}

const palette: Record<string, string> = {
  TypeScript: '#6099f0', JavaScript: '#edcf53', Python: '#f19a60', Rust: '#df9675',
  Go: '#5fd3da', C: '#a1b0be', 'C++': '#e579a9', HTML: '#d36b51', CSS: '#a681e8',
  'C#': '#b29bf2', Dart: '#59b5cc', Ruby: '#ef8377', PHP: '#9bace6', Vue: '#74d09a',
  Shell: '#8ed59c', Java: '#ee786d', Kotlin: '#ad86f7', Swift: '#f28452', Unknown: '#818896',
}
const color = (language: string) => {
  if (Object.hasOwn(palette, language)) return palette[language]
  if (['Other', '其他'].includes(language)) return '#777e89'
  let hue = 0
  for (const c of language) hue = (hue * 13 + c.charCodeAt(0)) % 360
  return 'hsl(' + hue + ' 58% 68%)'
}
const dot = (v: string) => `<svg width="9" height="9" aria-hidden="true"><circle cx="4.5" cy="4.5" r="4.4" fill="${color(v)}"/></svg>`
const languageName = (v: string) => v === 'Unknown' ? t('Unspecified','未标注') : escape(v)
const stamp = (value: string) => `<time datetime="${escape(value)}" title="${date(value)}">${ago(value)}</time>`
const fmt = (v: number | undefined) => v === undefined ? '—' : number(v)
const logomark = '<img width="24" src="/mark.svg" alt="">'

function metric(name: 'repository' | 'session' | 'shield', title: string, total: number | undefined, extra: string, label: string) {
  return `<article class="metric ${name}">
    <h2>${icon(name,20)}${title}</h2>
    <div class="readout"><strong>${fmt(total)}</strong>${extra}</div>
    <a class="source-tag" href="/method#${name}"><span class="pin"></span>${label} ${icon('info',13)}</a>
    </article>`
}

function metricGrid(summary?: Summary) {
  const git = summary?.github
  const g = git?.lastScan || git?.repositories ? git : undefined
  const reports = summary?.reports
  return metric('repository', t('Verified repositories','正文核验仓库'), g?.repositories,
    `<span class="second">${icon('star',15)}${fmt(g?.stars)} ${t('stars','星标')}</span>`,
    git && !g ? t('Awaiting first scan','等待首次采集') : t('GitHub · license checked','GitHub · 许可正文已核对')) +
    metric('session',t('Sessions migrated','已迁移会话'), reports?.sessions,
    `<span class="second">${fmt(reports?.skills)} ${t('skills','技能')}</span>`,
    t('Voluntary reports','用户自愿上报') + ' · ' + fmt(reports?.batches) + t(' batches',' 批次')) +
    metric('shield', t('ClaudeBot blocks','ClaudeBot 拦截'), summary?.blocks.count, '',
      t('Signed by sites · UA + IP','站点签名 · UA 与 IP 双校验'))
}

function languages(g?: Inventory) {
  const langs = g?.languages ?? []
  const data = langs.slice(0,5)
  const whole = g?.repositories ?? 0
  if (!data.length || !whole) return `<div class="empty compact">${icon('code',26)}
    <p>${t('The language breakdown appears after the first verification.','首个仓库通过核验后显示语言分布。')}</p></div>`
  const rest = whole - data.reduce((n, r) => n + r.count, 0)
  if (rest > 0) data.push({ language: t('Other','其他'), count: rest })
  let x = 0
  const bars = data.map(r => {
    const width = r.count / whole * 1000
    const bar = `<rect x="${x}" width="${Math.max(.5, width-3)}" height="10" fill="${color(r.language)}"/>`
    x += width
    return bar
  }).join('')
  return `<svg viewBox="0 0 1000 10" class="bar" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>
    <ul class="language-list">${data.map(row =>
      `<li>${dot(row.language)}<span>${languageName(row.language)}</span><b>${number(row.count)}</b>
      <small>${(row.count / whole * 100).toFixed(1)}%</small></li>`).join('')}</ul>`
}

function row(entry: Repo) {
  const [owner, repo] = entry.repo.split('/')
  const language = entry.language ?? 'Unknown'
  const path = '/repo/' + entry.repo
  return `<li><a class="feed-row" title="${escape(entry.repo)}" href="${path}">
    <span class="repo-name">${icon('repository',17)}<span><span class="owner">${escape(owner!)}/</span>${escape(repo!)}</span></span>
    <span class="lang">${dot(language)}${languageName(language)}</span>
    <span class="stars">${icon('star',14)}${number(entry.stars)}</span>
    <span class="added">${stamp(entry.firstSeen)}</span>${icon('arrow',16)}
  </a></li>`
}

function readout(status: 'loading' | 'ok' | 'failed', at?: string) {
  const ok = status === 'ok'
  const label = status === 'loading' ? t('Syncing','同步中') : ok ? t('Updated','更新于') :
    (at ? t('Last successful update','上次成功更新') : t('Feed unavailable','数据源暂不可用'))
  return `<span class="sync ${status}"><span class="pin"></span>${label}
    ${at ? '<time title="' + date(at) + '">' + date(at).slice(11) + '</time>' : ''}</span>`
}

export function dashboard() {
  let state: Summary | undefined
  let failed = false
  let loading = false
  let sort = 'latest'
  let limit = 6
  get('main').innerHTML = `<section class="hero">${exitPrint()}
    <div class="intro"><p class="eyebrow"><i></i> #DECLAUDE <span class="exit-line">/</span> ZERO LOCK-IN</p>
    <h1>${t('Live Observatory','迁移观测站')}</h1>
    <p class="lede">${t('Quit Claude. Keep your sessions, skills and tools.','告别 Claude，带走会话、技能和工具配置。')}</p>
    <div class="actions"><button class="button primary" id="install">${icon('terminal')}${t('Get the CLI','获取迁移工具')}</button>
    <button class="button" id="lookup">${icon('search',17)}${t('Check a repository','查询仓库')}</button></div></div></section>
    <section aria-label="${t('Current observations','观测指标')}">
      <div class="line-head"><h2 class="small-title">${icon('pulse',18)}${t('Network overview','全站概览')}</h2>
        <div class="updates"><span id="sync" aria-live="polite">${readout('loading')}</span>
        <button id="refresh" class="square" aria-label="${t('Refresh data','刷新数据')}" title="${t('Refresh now','立即刷新')}">${icon('refresh',15)}</button></div></div>
      <div id="metrics" class="metrics">${metricGrid()}</div>
      <div id="warning" role="status" class="alert" hidden></div>
    </section>
    <div class="dashboard">
      <section class="panel wall">
        <div class="panel-title"><div><h2>${t('Verified feed','最新核验')}</h2><p>${t('Public repositories with a verified MITNC-1.1 license.','已核验 MITNC-1.1 许可正文。')}</p></div>
          <label class="sort">${icon('sort',15)}
            <select id="sort" aria-label="${t('Sort the latest results','排序最新结果')}">
              <option value="latest">${t('Newest','最新')}</option><option value="stars">${t('Stars','星标')}</option>
            </select>${icon('down',14)}
          </label></div>
        <div class="head-row"><span>${t('Repository','仓库')}</span><span>${t('Language','语言')}</span>
          <span>${t('Stars','星标')}</span><span>${t('First seen','首次核验')}</span></div>
        <div id="feed"></div>
        <button type="button" id="more" class="more" hidden>${t('Show more','查看更多')} ${icon('down',16)}</button>
        <div class="panel-foot"><span id="scanned">${icon('info',14)}${t('Partial GitHub coverage.','仅覆盖部分 GitHub 公开仓库。')}</span>
          <a href="/method#repository">${t('Method','核验方法')} ${icon('arrow',14)}</a></div>
      </section>
      <aside><section class="panel languages"><h2>${t('Top languages','主要语言')}</h2><div id="languages">${languages()}</div></section>
        <a class="print-link panel" href="/receipt">
          <div class="slip" aria-hidden="true"><div>${logomark}<b>BYECLAUDE</b></div><strong>EXIT<br>RECEIPT</strong><i>✓</i><span></span></div>
          <div><h2>${t('Exit receipt','分手交割单')}</h2><p>${t('Make your own, privately.','在浏览器本地生成。')}</p>
          <span>${t('Open studio','制作小票')} ${icon('arrow',16)}</span></div>
        </a></aside>
    </div>`
  function paintFeed() {
    const list = state?.github.latest.filter(item => validRepo(item.repo)) ?? []
    if (sort === 'stars') list.sort((a,b) => b.stars - a.stars)
    get('more').hidden = list.length <= limit
    const feed = get('feed')
    const current = document.activeElement
    const href = current instanceof HTMLAnchorElement && feed.contains(current) ? current.href : ''
    if (list.length) {
      feed.innerHTML = '<ul class="feed">' + list.slice(0,limit).map(row).join('') + '</ul>'
      if (href) Array.from(feed.querySelectorAll('a')).find(a => a.href === href)?.focus({ preventScroll: true })
      return
    }
    const label = failed ? t('Couldn’t load verified repositories','暂时无法获取仓库') :
      !state ? t('Looking up public records…','正在查询公开记录…') : t('No verified repositories yet','尚无通过核验的仓库')
    feed.innerHTML = `<div class="empty">${icon('repository',27)}<h3>${label}</h3><p>${failed ?
      t('Refresh to try again.','请点击刷新重试。') : t('Only full license matches appear here.','这里只显示许可正文完全匹配的仓库。')}</p>
      ${state ? '<button id="add" class="button">' + icon('plus',16) + t('Submit a public repo','提交公开仓库') + '</button>' : ''}</div>`
    if (get('add')) get('add').onclick = findRepository
  }
  const refresh = async () => {
    if (loading) return
    loading = true
    const button = get<HTMLButtonElement>('refresh')
    button.disabled = true
    try {
      const previous = state
      state = validateSummary(await request<Summary>('summary'))
      failed = false
      const metrics = get('metrics')
      const active = document.activeElement
      const focus = active instanceof HTMLAnchorElement && metrics.contains(active) ? active.href : ''
      metrics.innerHTML = metricGrid(state)
      if (focus) Array.from(metrics.querySelectorAll('a')).find(a => a.href === focus)?.focus({ preventScroll: true })
      if (previous) {
        const changed = {
          repository: previous.github.repositories !== state.github.repositories || previous.github.stars !== state.github.stars,
          session: previous.reports.sessions !== state.reports.sessions || previous.reports.skills !== state.reports.skills,
          shield: previous.blocks.count !== state.blocks.count,
        }
        for (const [name, update] of Object.entries(changed)) {
          if (update) metrics.querySelector('.metric.' + name)?.classList.add('updated')
        }
      }
      get('languages').innerHTML = languages(state.github)
      const scan = state.github.lastScan
      get('scanned').innerHTML = icon('info',14) + t('Partial GitHub sample', 'GitHub 部分样本') +
        (scan ? ' · ' + t('Last scan ', '最近采集 ') + stamp(scan) : '')
      get('warning').hidden = true
    } catch {
      failed = true
      get('warning').hidden = false
      get('warning').textContent = state ? t('Showing the last response. Automatic refresh will retry.','以下是上次的数据，将自动重试。') :
        t('No connection to the API. Missing data is shown as a dash.','暂时无法访问 API，未获取的数据以横线表示。')
    } finally {
      loading = false
      button.disabled = false
      get('sync').innerHTML = readout(failed ? 'failed' : 'ok', state?.asOf)
      paintFeed()
    }
  }
  get('install').onclick = install
  get('lookup').onclick = findRepository
  get('refresh').onclick = refresh
  get('sort').onchange = event => { sort = (event.currentTarget as HTMLSelectElement).value; paintFeed() }
  get('more').onclick = () => { limit += 6; paintFeed() }
  paintFeed()
  void refresh()
  window.setInterval(() => { if (!document.hidden) void refresh() }, 30000)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh() })
}
