export const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export const en = 'en'
export const cn = 'zh-CN'
export const lang = () => document.documentElement.lang
export const t = (english: string, chinese: string) => lang() === cn ? chinese : english
export const number = (n: number) => n.toLocaleString('en-US')
export const source = 'https://github.com/cookiesheep/byeclaude-kit'
export const validRepo = (s: string) =>
  /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[\w.-]{1,100}$/i.test(s) && !/\/\.{1,2}$/.test(s)
export const escape = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;')
export const date = (utc: string) => new Date(utc).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
export function ago(utc: string) {
  const n = Math.max(0, Math.round((Date.now() - Date.parse(utc)) / 1000))
  if (n < 60) return t('Just now', '刚刚')
  if (n < 3600) return Math.floor(n / 60) + t('m ago', ' 分钟前')
  if (n < 86400) return Math.floor(n / 3600) + t('h ago', ' 小时前')
  return Math.floor(n / 86400) + t('d ago', ' 天前')
}
const icons = {
  repository: 'M6 4h13v16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm-2 14a2 2 0 0 1 2-2h13M9 8h5M9 12h3',
  star: 'm12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5L7 14.5l-5-5 7-1Z',
  check: 'm5 12 5 5L20 6',
  verified: 'm12 2 3 1.9 3.4.7 1 3.4 2.1 3-1 3.3.1 3.4-3 1.6-2.4 2.3L12 21l-3.4.6-2.4-2.3-3-1.6.1-3.4-1-3.3 2.1-3 1-3.4L9 4Z M8 12l2.7 2.7 5.8-6',
  session: 'M15 13v3H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1M8 10h14m-4-4 4 4-4 4',
  shield: 'M12 2 3.8 5v6c0 5.5 3.6 8.7 8.2 11 4.6-2.3 8.2-5.5 8.2-11V5ZM8.8 12h6.4',
  starburst: 'M12 2v20M2 12h20M5 5l14 14M5 19 19 5',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  close: 'M6 6l12 12M18 6 6 18',
  external: 'M6 18 18 6M7 6h11v11',
  down: 'm6 9 6 6 6-6',
  sort: 'M8 20V4M4 8l4-4 4 4m4-4v16m-4-4 4 4 4-4',
  refresh: 'M20.6 10A8.5 8.5 0 0 0 5 7l-2 3m0-6v6h6M3.4 14A8.5 8.5 0 0 0 19 17l2-3m0 6v-6h-6',
  terminal: 'M4 6l6 6-6 6m9 0h7',
  copy: 'M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 16a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 1',
  receipt: 'M5 2l3 2 4-2 4 2 3-2v20l-3-2-4 2-4-2-3 2ZM9 8h6m-6 4h6m-6 4h3',
  download: 'M12 2v13m-5-5 5 5 5-5M4 16v5h16v-5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  plus: 'M12 4v16M4 12h16',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18m-9-9q8 9 0 18-8-9 0-18',
  lock: 'M5 10h14v11H5Zm3 0V7a4 4 0 0 1 8 0v3m-4 5v2',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v5m0-9v.5',
  pulse: 'M2 12h5l2-7 5 14 2-7h6',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 3 10 21',
  git: 'M9 19c-4.5 1.5-4.5-2.5-6-3m12 6v-3.8c0-1.2-.2-2-.7-2.6 3.2-.4 6.7-1.6 6.7-7a5.4 5.4 0 0 0-1.5-3.7 5 5 0 0 0-.2-3.4S18 1 15.5 2.7a13 13 0 0 0-7 0C6 1 4.7 1.5 4.7 1.5a5 5 0 0 0-.2 3.4A5.4 5.4 0 0 0 3 8.6c0 5.4 3.5 6.6 6.7 7-.5.6-.7 1.4-.7 2.6V22',
} as const
export function icon(name: keyof typeof icons, size = 18) {
  return '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" width="' +
    size + '" height="' + size + '"><path d="' + icons[name] + '"/></svg>'
}

let timeout: number | undefined
export function toast(message: string) {
  const bar = get('toast')
  bar.textContent = message
  bar.hidden = false
  window.clearTimeout(timeout)
  timeout = window.setTimeout(() => { bar.hidden = true }, 3200)
}
export async function copyText(text: string, button: HTMLElement) {
  try {
    await navigator.clipboard.writeText(text)
    const html = button.innerHTML
    button.innerHTML = icon('check', 16) + t('Copied', '已复制')
    button.setAttribute('disabled', '')
    window.setTimeout(() => {
      button.innerHTML = html
      button.removeAttribute('disabled')
    }, 1700)
  } catch {
    const block = document.createElement('textarea')
    block.value = text
    block.readOnly = true
    block.setAttribute('aria-label', t('Select and copy','选中并复制'))
    button.after(block)
    block.focus()
    block.select()
  }
}
export function modal(title: string, content: string) {
  const dialog = get<HTMLDialogElement>('dialog')
  dialog.innerHTML = '<div class="modal-head"><h2 id="dialog-title">' + escape(title) + '</h2>' +
    '<button id="close" class="square" aria-label="' + t('Close','关闭') + '">' + icon('close') + '</button></div>' + content
  get('close').onclick = () => dialog.close()
  dialog.onclick = ev => {
    if (ev.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (ev.clientX < box.left || ev.clientX > box.right || ev.clientY < box.top || ev.clientY > box.bottom) dialog.close()
  }
  dialog.showModal()
}
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const result = await fetch('/v1/' + path, { ...init, credentials: 'omit', signal: AbortSignal.timeout(12000), redirect: 'error' })
  if (!result.ok) throw new ApiError(result.status)
  return result.json() as Promise<T>
}
export class ApiError extends Error {
  constructor(readonly status: number) { super('HTTP ' + status) }
}
