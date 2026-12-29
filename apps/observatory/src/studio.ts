import { receiptSvg, cardWidth, cardHeight, type ReceiptCounts } from '../../../packages/cli/src/receipt.js'
import { crumb } from './evidence.js'
import { get, icon, t, toast } from './ui.js'

const fields: [keyof ReceiptCounts, string, string][] = [
  ['sessions','Sessions migrated','迁移会话'],
  ['skills','Skills transferred','迁移技能'],
  ['mcp','MCP servers','MCP 服务'],
  ['memoryChars','Memory characters','记忆字符'],
  ['coveredLines','Source lines covered','许可头覆盖行数'],
]
function save(url: string, ext: 'png' | 'svg') {
  const link = document.createElement('a')
  link.href = url
  link.download = 'breakup-receipt-preview.' + ext
  link.click()
}
export function studio() {
  get('main').innerHTML = crumb(t('Receipt studio','小票工作室')) + `<div class="studio">
    <section>
      <p class="eyebrow">${icon('receipt',16)} ${t('Receipt studio','小票工作室')}</p>
      <h1>${t('Your breakup receipt','你的分手交割单')}</h1>
      <p class="lede">${t('Turn your migration counts into a card. Manual previews carry a distinct stamp.',
        '用迁移数字制作分享卡片。手填预览会盖上独立的预览章。')}</p>
      <form id="fields" autocomplete="off">
        ${fields.map(([key,en,zh],i) => `<label for="${key}"><span><small>0${i+1}</small>${t(en,zh)}</span>
          <input id="${key}" type="text" inputmode="numeric" maxlength="12" pattern="[0-9]{0,12}" placeholder="0"></label>`).join('')}
      </form>
      <p id="form-error" role="alert" hidden class="field-error">${t('Use non-negative integers only, up to 12 digits.','请输入不超过 12 位的非负整数。')}</p>
      <div class="actions"><button class="button primary" id="png">${icon('download',17)}${t('Download PNG','下载 PNG')}</button>
        <button class="button" id="svg">${icon('download',17)}SVG</button>
        <button class="link" id="clear">${t('Reset','清空')}</button>
      </div>
      <p class="note">${icon('lock',14)}${t('Private in this tab. No upload or change to public totals.',
        '只在当前标签页处理，不会上传或改变公开统计。')}</p>
      <details><summary>${t('How do I get a locally checked stamp?','如何获得本地核验章？')}</summary>
        <p>${t('After a successful migration, export your card from the same profile.',
          '迁移完成后，在同一配置目录下导出小票。')}</p>
        <pre class="code"><code>byeclaude-kit receipt --out ./receipt</code></pre></details>
    </section>
    <div class="print-stage">
      <div class="stage-rail"><span>${icon('receipt',15)} ${t('Live preview','实时预览')}</span><span>2280 × 3300 PNG</span></div>
      <div id="ticket"></div>
    </div>
  </div>`
  let blobUrl = ''
  const pane = get('ticket')
  const form = get<HTMLFormElement>('fields')
  const png = get<HTMLButtonElement>('png')
  const svg = get<HTMLButtonElement>('svg')
  function render() {
    const counts: ReceiptCounts = { sessions: 0, skills: 0, mcp: 0, memoryChars: 0, coveredLines: 0 }
    let valid = true
    for (const [key] of fields) {
      const input = get<HTMLInputElement>(key)
      const ok = /^\d{0,12}$/.test(input.value)
      input.setAttribute('aria-invalid', String(!ok))
      if (!ok) valid = false
      counts[key] = Number(input.value)
    }
    get('form-error').hidden = valid
    png.disabled = svg.disabled = !valid
    if (!valid) return
    // Only locally validated numbers enter the shared static-vector renderer.
    const art = receiptSvg(counts, 'preview')
    pane.innerHTML = art
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    blobUrl = URL.createObjectURL(new Blob([art], { type: 'image/svg+xml;charset=utf-8' }))
  }
  form.oninput = render
  form.onsubmit = e => e.preventDefault()
  get('clear').onclick = () => { form.reset(); render(); get('sessions').focus() }
  svg.onclick = () => save(blobUrl, 'svg')
  png.onclick = async () => {
    const url = blobUrl
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = cardWidth * 3
      canvas.height = cardHeight * 3
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error('No local canvas')
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const file = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!file || url !== blobUrl) throw Error('Preview changed')
      const link = URL.createObjectURL(file)
      save(link, 'png')
      window.setTimeout(() => URL.revokeObjectURL(link), 10000)
    } catch { toast(t('Try again or download the SVG.','请重试或下载 SVG。')) }
  }
  window.addEventListener('pagehide', event => { if (!event.persisted) URL.revokeObjectURL(blobUrl) })
  render()
}
