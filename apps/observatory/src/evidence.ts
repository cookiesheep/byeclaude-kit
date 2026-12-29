import type { Repo } from '../../api/src/github.js'
import { ApiError, copyText, date, escape, get, icon, modal, number, request, source, t, validRepo } from './ui.js'

export function install() {
  const command = [
    'git clone --branch v0.1.0-rc.1 --depth 1 ' + source + '.git',
    'cd byeclaude-kit',
    'npm ci --ignore-scripts',
    'npm run build',
    'npm install --global --ignore-scripts ./packages/cli --install-links',
    'byeclaude-kit --version',
  ].join('\n')
  modal(t('Get the CLI','获取命令行工具'), `<p>${t(
    'Use Node.js 24.14+ and Git. Install a tagged build from source in a fresh directory.',
    '请准备 Node.js 24.14+ 和 Git，在新目录中从已打标签的源码安装。')}</p>
    <pre class="code"><code>${escape(command)}</code></pre>
    <div class="actions"><button class="button primary" id="copy-install">${icon('copy',16)}${t('Copy install steps','复制安装步骤')}</button>
    <a class="button" href="${source}">GitHub ${icon('external',16)}</a></div>
    <p class="note">${t('In your own project run','在自己的项目中执行')} <code>byeclaude-kit migrate --dry-run</code>.
    ${t('Check the proposed changes before applying. Native session readback requires Codex CLI.',
    '先检查拟变更内容。原生会话回读需要安装 Codex CLI。')}</p>`)
  get('copy-install').onclick = () => copyText(command, get('copy-install'))
}

export function findRepository() {
  modal(t('Check a public repository','查询公开仓库'), `<p>${t(
    'Enter the GitHub owner and repository name. Submit only public names.',
    '请填写 GitHub 所有者和仓库名。仅限公开仓库。')}</p>
    <form id="lookup-form">
      <label for="slug">${t('GitHub repository','GitHub 仓库')}</label>
      <input type="text" id="slug" name="slug" spellcheck="false" placeholder="owner/repository" autocomplete="off" required maxlength="190">
      <p role="alert" class="field-error" id="invalid" hidden></p>
      <button class="button primary" type="submit">${icon('search',16)}${t('View evidence','查看核验依据')}</button>
    </form>`)
  const slug = get<HTMLInputElement>('slug')
  slug.focus()
  get('lookup-form').onsubmit = event => {
    event.preventDefault()
    const repo = slug.value.trim().replace(/^https:\/\/github\.com\//i,'').replace(/\/$/,'')
    if (!validRepo(repo)) {
      get('invalid').hidden = false
      get('invalid').textContent = t('Please use owner/repository.','请输入 owner/repository 格式的仓库名。')
      return
    }
    location.assign('/repo/' + repo)
  }
}

export function crumb(title: string) {
  return `<p class="crumb"><a href="/">${t('Overview','概览')}</a><span>/</span>${title}</p>`
}

function proof(repo: Repo) {
  if (!validRepo(repo.repo) || !/^[a-f0-9]{40,64}$/i.test(repo.commit)) throw Error('Invalid proof')
  const full = escape(repo.repo)
  const base = 'https://github.com/' + full
  const path = (file: string) => `<a href="${base}/blob/${repo.commit}/${file.split('/').map(p => encodeURIComponent(p)).join('/')}">${escape(file)} ${icon('external',15)}</a>`
  const url = location.origin
  const code = '[![MITNC verification](' + url + '/v1/badge/' + full + '.svg)](' + url + '/repo/' + full + ')'
  const data = [
    [t('Repository','仓库'), `<a href="${base}">${full} ${icon('external',15)}</a>`],
    [t('License text','许可正文'), path(repo.licensePath)],
    ...(repo.declarationPath ? [[t('Declaration','采用声明'),path(repo.declarationPath)]] : []),
    [t('Commit','提交'), `<a class="mono" href="${base}/commit/${repo.commit}">${repo.commit} ${icon('external',15)}</a>`],
    [t('Primary language','主要语言'), repo.language ? escape(repo.language) : t('Unspecified','未标注')],
    [t('Stars at check','核验时星标'), number(repo.stars)],
    [t('First verified','首次通过'), date(repo.firstSeen)],
    [t('Last verified','最近核验'), date(repo.verifiedAt)],
  ]
  get('evidence').innerHTML = `<article class="panel detail"><p class="good">${icon('verified',19)}MITNC-1.1 · ${t('Verified','已核验')}</p>
    <h1>${full}</h1>
    <p>${t('A license file matched the MITNC-1.1 text at this revision. Check its scope before using the code.',
      '下列提交中的许可文件符合 MITNC-1.1 正文。使用代码前，请核对该文件的适用目录。')}</p>
    <dl>${data.map(([key,val]) => `<div><dt>${key}</dt><dd>${val}</dd></div>`).join('')}</dl></article>
    <aside><section class="panel detail"><h2>${t('README badge','README 徽章')}</h2>
    <img alt="MITNC-1.1" class="badge" src="/v1/badge/${full}.svg">
    <pre class="code"><code>${escape(code)}</code></pre>
    <button id="copy-md" class="button">${icon('copy',16)}${t('Copy Markdown','复制 Markdown')}</button>
    <p class="note">${t(
      'The badge follows the latest check. It becomes neutral if evidence expires or fails verification.',
      '徽章跟随最新结果。证据过期或核验失败时，会回到中性状态。')}</p></section>
    <a class="method-link" href="/method#repository">${t('How verification works','了解核验流程')} ${icon('arrow',16)}</a></aside>`
  get('copy-md').onclick = () => copyText(code, get('copy-md'))
}

export async function evidence(repo: string) {
  const wrap = get('main')
  wrap.innerHTML = crumb(t('Repository evidence','仓库核验')) + `<div id="evidence" class="split">
    <p>${t('Reading public evidence…','正在查询公开记录…')}</p></div>`
  const valid = validRepo(repo)
  document.title = (valid ? repo + ' · ' : '') + t('Repository evidence','仓库核验') + ' · ByeClaude'
  const route = 'repo/' + repo
  try {
    if (!valid) throw new ApiError(400)
    const data = await request<{ repository: Repo }>(route)
    proof(data.repository)
  } catch (err) {
    const missing = err instanceof ApiError && err.status === 404
    const title = !valid ? t('Invalid repository name','无效的仓库名') :
      missing ? t('No current verification','暂时没有有效核验') : t('Service unavailable','服务暂不可用')
    get('evidence').innerHTML = `<article class="panel detail wide"><p class="eyebrow">${t('Repository lookup','仓库查询')}</p>
      <h1>${title}</h1>
      ${valid ? '<p class="mono">' + escape(repo) + '</p>' : ''}
      ${missing ? '<p>' + t(
        'This repository may be new, outside the sample, or missing a matching license. A request sends the public name to the next scheduled scan.',
        '可能尚未收录、证据过期，或缺少匹配的许可。申请核验会将公开仓库名加入后续定时采集。') + '</p>' : ''}
      <div class="actions">${missing ? '<button id="queue" class="button primary">' + icon('plus',16) + t('Request verification','申请核验') + '</button>' : ''}
      <button id="another" class="button">${icon('search',16)}${t('Check another','查询其他仓库')}</button></div>
      <p role="status" id="job" class="note"></p></article>`
    get('another').onclick = findRepository
    if (!missing) return
    const button = get<HTMLButtonElement>('queue')
    button.onclick = async () => {
      button.disabled = true
      try {
        await request(route, { method: 'POST' })
        get('job').textContent = t('Queued. Revisit this URL after the next scan. Submission does not guarantee a match.',
          '已加入队列。下次采集后可回到本页查看结果。提交不代表通过核验。')
      } catch (e) {
        button.disabled = false
        get('job').textContent = e instanceof ApiError && e.status === 429 ?
          t('Too many requests. Try later.','请求过多，请稍后再试。') :
          t('Could not queue the request. Please retry later.','未能加入队列，请稍后再试。')
      }
    }
  }
}

export function method() {
  get('main').innerHTML = crumb(t('Methodology','数据说明')) + `<article class="method">
    <p class="eyebrow">${t('Data sources','数据来源')}</p>
    <h1>${t('What the numbers mean','如何理解这些数字')}</h1>
    <p class="lede">${t('Three separate sources, each with its own limits. The dashboard refreshes every 30 seconds while visible.',
      '三个独立来源分别统计。页面可见时，每 30 秒尝试刷新一次。')}</p>
    <section id="repository"><h2>${icon('repository',22)}${t('GitHub repositories','GitHub 仓库')}</h2>
    <p>${t('The collector searches code and READMEs in shards, then checks public, non-fork repositories against the full MITNC-1.1 text at a pinned default-branch commit. A filename, badge or SPDX line alone is insufficient.',
      '采集器分片搜索代码和 README，再锁定默认分支的提交，核对非 fork 公开仓库中的 MITNC-1.1 许可正文。单独的文件名、徽章或 SPDX 标识无法通过。')}</p>
    <p>${t('Each repository ID counts once. Stars and primary language come from the last check. One license may cover only a subdirectory. First seen records when we first verified it. The license may have changed earlier.',
      '按仓库 ID 去重，星标和主要语言来自最近一次核验。许可可能仅适用于子目录。首次核验时间可能晚于维护者实际切换许可的日期。')}</p>
    <p>${t('GitHub search has indexing and pagination limits. The feed shows the latest 24 matches in a partial sample. Scheduled scans run every five minutes. Rechecks are due daily. Evidence over 72 hours old is excluded.',
      'GitHub 索引和分页有上限。动态墙展示已收录样本中最新的 24 项。每五分钟触发一轮采集，已收录仓库每天进入复查队列，超过 72 小时的旧证据停止计数。')}</p>
    <a href="https://github.com/the-shop/mitnc/tree/v1.1">MITNC-1.1 ${icon('external',15)}</a>
    <a href="https://docs.github.com/en/rest/search/search">GitHub Search API ${icon('external',15)}</a></section>
    <section id="session"><h2>${icon('session',22)}${t('Voluntary migration reports','自愿迁移上报')}</h2>
    <p>${t('The CLI can preview the exact endpoint and payload before sending a random batch ID, schema version, verified Codex session count and skill count. No message content, device ID, project or path belongs in a report.',
      'CLI 可以先展示接收地址和完整载荷，经确认后只发送随机批次号、格式版本、通过本地 Codex 回读的会话数和技能数。上报不含对话、设备标识、项目名或路径。')}</p>
    <p>${t('Totals reflect accepted reports. Repeat sends of a batch count once. They cannot establish a unique user count or prove migration. A later local revert does not withdraw an earlier report.',
      '指标汇总成功接收的自报批次，同一批次重复发送只计一次。无法用来推算独立用户数或证明迁移真实发生。之后的本地回退不会撤回已提交的报告。')}</p></section>
    <section id="shield"><h2>${icon('shield',22)}${t('Signed ClaudeBot blocks','站点签名拦截')}</h2>
    <p>${t('Participating gateways check both the training crawler user agent and an official IP range before returning 403. The service verifies a site signature, timestamp and single-use nonce for every submitted block.',
      '参与站点的网关同时匹配训练爬虫 UA 和官方 IP 段，返回 403 后可发送计数。服务端对每次上报校验站点签名、时间戳和一次性随机数。')}</p>
    <p>${t('A signature authenticates a site report. It cannot independently prove the original request. Traffic outside participating sites, search requests and user-triggered fetches are excluded.',
      '签名只认证上报站点，无法独立证明每次原始请求。没有参与的站点、搜索请求及用户触发的抓取均不计入。')}</p>
    <a href="https://claude.com/crawling/bots.json">Anthropic IP ranges ${icon('external',15)}</a></section>
    <section><h2>${icon('lock',22)}${t('Privacy and reproducibility','隐私与复查')}</h2>
    <p>${t('The edge can see a sender’s address. The app retains short-lived keyed rate-limit digests and batch digests, never raw IPs in the counter store. The receipt studio runs locally and sends no input to the API.',
      '接收端可见请求来源地址。计数库仅保留短期的限流摘要和去重用的批次摘要，不保存原始 IP。小票编辑器在浏览器本地运行，输入内容不会发送给 API。')}</p>
    <a href="/v1/summary">${t('Read the public JSON','查看公开 JSON')} ${icon('external',15)}</a></section>
  </article>`
  if (['#repository','#session','#shield'].includes(location.hash)) get(location.hash.slice(1)).scrollIntoView()
}
