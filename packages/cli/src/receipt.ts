import { glyph, type Point } from './receipt-font.js'

export interface ReceiptCounts {
  sessions: number
  skills: number
  mcp: number
  memoryChars: number
  coveredLines: number
}

const rows = [
  ['sessions', 'SESSIONS'],
  ['skills', 'SKILLS'],
  ['mcp', 'MCP SERVERS'],
  ['memoryChars', 'MEMORY CHARS'],
  ['coveredLines', 'LINES COVERED'],
] as const

// Deliberately never enumerate, stringify or embed the whole caller-provided object.
function totals(counts: ReceiptCounts) {
  return rows.map(([key, label]) => {
    const n = counts[key]
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Invalid receipt count for ' + key)
    return { label, value: String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') }
  })
}

export function receiptText(counts: ReceiptCounts): string {
  const width = 44
  const border = '+' + '-'.repeat(width + 2) + '+'
  function row(left: string, right = ''): string {
    const used = left.length + right.length + (left.match(/[\u4e00-\u9fff]/g)?.length ?? 0)
    return '| ' + left + ' '.repeat(width - used) + right + ' |'
  }
  return [
    border,
    row('BYECLAUDE-KIT', 'LOCAL COPY'),
    row('BREAKUP RECEIPT  /  分手交割单', '[OK]'),
    border,
    ...totals(counts).map(({ label, value }, i) => row('0' + (i + 1) + '  ' + label, value)),
    border,
    row('COUNTS ONLY', 'NO IDENTIFIERS'),
    row('THANK YOU FOR MOVING ON.', '||| | ||| ||'),
    border,
  ].join('\n')
}

export function shareCopy(counts: ReceiptCounts): Record<string, string> {
  const [sessions, skills, mcp, memory, lines] = totals(counts).map(item => item.value)
  const en = 'Sessions ' + sessions + ' · Skills ' + skills + ' · MCP servers ' + mcp +
    ' · Memory characters ' + memory + ' · Covered lines ' + lines
  const zh = sessions + ' 个会话、' + skills + ' 个技能、' + mcp + ' 个 MCP 服务、' +
    memory + ' 个记忆字符，许可头覆盖 ' + lines + ' 行代码。'
  return {
    X: 'I kept the context. Here’s my local breakup receipt from byeclaude-kit.\n' + en + '\n#DeClaude',
    小红书: '和 Claude 分手，记忆打包带走 🧾\n' + zh + '\n用 byeclaude-kit 本地生成，只晒数字。\n#开发工具 #DeClaude',
    V2EX: '用 byeclaude-kit 搬了一次 Claude 工作区。我的本地交割单共计 ' + zh + '分享图只包含计数。',
    HN: 'My local Claude migration with byeclaude-kit\n' + en + '. This receipt contains aggregate counts only.',
  }
}

export const cardWidth = 760
export const cardHeight = 1100
export const inks = ['#e6e6e2', '#d6d6d1', '#faf9f4', '#171816', '#e94820'] as const
const [background, shadow, paper, black, orange] = inks
type Ink = (typeof inks)[number]

export interface ReceiptPath {
  ink: Ink
  // Zero denotes a polygon. Open strokes use round joins and caps.
  width: number
  points: Point[]
}

function tear(y: number, direction: number): Point[] {
  return Array.from({ length: 101 }, (_, i) => [30 + i * 7, y + (i % 2) * 6 * direction])
}

function star(x: number, y: number, r: number): Point[] {
  return Array.from({ length: 10 }, (_, i) => {
    const angle = Math.PI * (i / 5 - 0.5)
    const radius = i % 2 ? r * 0.46 : r
    return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius]
  })
}

function circle(r: number): Point[] {
  return Array.from({ length: 97 }, (_, i) => [
    Math.cos(i * Math.PI / 48) * r, Math.sin(i * Math.PI / 48) * r,
  ])
}

function sealPoint([x, y]: Point): Point {
  const a = -13 * Math.PI / 180
  return [569 + x * Math.cos(a) - y * Math.sin(a), 252 + x * Math.sin(a) + y * Math.cos(a)]
}

// The same display list drives browser SVG previews and the offline PNG printer.
export function receiptLayout(counts: ReceiptCounts): ReceiptPath[] {
  return drawReceipt(totals(counts))
}

function drawReceipt(items: ReturnType<typeof totals>, preview = false): ReceiptPath[] {
  const paths: ReceiptPath[] = []
  const add = (ink: Ink, width: number, points: Point[]) => paths.push({ ink, width, points })
  const rect = (ink: Ink, x: number, y: number, w: number, h: number) =>
    add(ink, 0, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]])
  function dash(y: number, step: number, w: number, h: number) {
    for (let x = 80; x < 680; x += step) rect(black, x, y, w, h)
  }
  function lettering(label: string, x: number, y: number, w: number, h: number, pen: number,
    tracking = 3, ink: Ink = black, seal = false) {
    const sx = (w - pen) / ((label.length - 1) * (6 + tracking) + 6)
    const sy = (h - pen) / 8
    let start = x + pen / 2
    for (const letter of label) {
      for (const stroke of glyph(letter)) {
        const points: Point[] = stroke.map(([u, v]) => [start + u * sx, y + pen / 2 + v * sy])
        add(ink, pen, seal ? points.map(sealPoint) : points)
      }
      start += (6 + tracking) * sx
    }
  }

  rect(background, 0, 0, cardWidth, cardHeight)
  const outline = [...tear(19, 1), ...tear(1076, -1).reverse()]
  add(shadow, 0, outline.map(([x, y]) => [x + 4, y + 8]))
  add(paper, 0, outline)

  // The broken heart is a fixed mark, as is the decorative barcode below.
  add(black, 0, [[80, 74], [90, 64], [98, 64], [103, 70], [96, 81], [104, 84], [100, 101], [80, 82]])
  add(black, 0, [[111, 69], [116, 64], [124, 64], [134, 74], [134, 82], [108, 107],
    [112, 82], [104, 79]])
  lettering('BYECLAUDE-KIT', 151, 74, 235, 20, 3)
  rect(black, 522, 65, 158, 37)
  lettering('LOCAL COPY', 540, 77, 122, 13, 2, 3, paper)
  rect(black, 80, 121, 600, 4)

  lettering('BREAKUP', 81, 156, 352, 68, 12.4, 4.2)
  lettering('RECEIPT', 81, 244, 352, 68, 12.4, 4.2)
  for (const [i, letter] of [...'分手交割单'].entries()) {
    for (const stroke of glyph(letter)) {
      add(black, 3.4, stroke.map(([x, y]) => [83 + i * 58 + x * 1.97, 339 + y * 1.97]))
    }
  }
  rect(black, 380, 355, 53, 3.2)

  // A local check mark. No network verification or public ranking is implied.
  const stamp = (width: number, points: Point[], ink: Ink = orange) =>
    add(ink, width, points.map(sealPoint))
  stamp(6, circle(103))
  stamp(2, circle(94))
  if (preview) stamp(4, star(0, -58, 18))
  else stamp(8, [[-23, -58], [-6, -42], [25, -74]])
  for (const side of [-1, 1]) stamp(0, star(54 * side, -49, 10))
  stamp(0, [[-115, -27], [115, -27], [115, 27], [-115, 27]])
  lettering(preview ? 'PREVIEW' : 'CHECKED', -97, -15, 194, 30, 5, 3.6, paper, true)
  lettering(preview ? 'MANUAL' : 'LOCALLY', -59, 43, 118, 17, 2.8, 3, orange, true)
  stamp(3, [[-25, 74], [25, 74]])
  // Deterministic gaps in the ink, independent of account, machine and counts.
  for (let i = 0; i < 129; i++) {
    const x = Math.sin(i * 73) * 110
    const y = Math.sin(i * 452) * 101
    if (Math.hypot(x, y) < 103 || Math.abs(y) < 24) {
      stamp(0.7 + i % 3 * 0.4, [[x, y], [x + 0.8 + i % 4, y - 0.4]], paper)
    }
  }

  dash(410, 20, 13, 3)
  lettering('INVENTORY', 81, 439, 112, 13, 2.1)
  lettering('COUNT', 617, 439, 62, 13, 2.1)
  items.forEach(({ label, value }, i) => {
    const y = 505 + i * 68
    lettering('0' + (i + 1), 81, y - 7, 25, 14, 2)
    rect(black, 123, y - 8, 2, 16)
    lettering(label, 144, y - 10, label.length * 17.5 - 4, 20, 3.2)
    const w = Math.min(282, 33 * value.length - 9)
    const scale = Math.min(1, 282 / (33 * value.length - 9))
    lettering(value, 679 - w, y - 17.5 * scale, w, scale * 35, scale * 5.4, 3.6)
    if (i < items.length - 1) dash(y + 34, 8, 2, 1.5)
  })
  rect(black, 80, 822, 600, 4)
  rect(black, 80, 831, 600, 1.5)
  lettering('COUNTS ONLY', 81, 860, 157, 15, 2.2)
  lettering('NO IDENTIFIERS', 481, 860, 198, 15, 2.2)

  const bars = '2113211112134111212131321121322121214112231111221321122141113212111321211124111132113121212311211'
  const unit = 412 / [...bars].reduce((sum, n) => sum + Number(n), 0)
  let x = 174
  for (const [i, digit] of [...bars].entries()) {
    const width = Number(digit) * unit
    if (i % 2 === 0) rect(black, x, 916, width, 64)
    x += width
  }
  lettering('THANK YOU FOR MOVING ON.', 189, 1009, 382, 15, 2.3, 4.7)
  return paths
}

function pathData({ width, points }: ReceiptPath): string {
  const coords = points.map(([x, y]) => Math.round(x * 100) / 100 + ' ' + Math.round(y * 100) / 100)
  return 'M' + coords.join(' ') + (width ? '' : 'Z')
}

export function receiptSvg(counts: ReceiptCounts, mode: 'checked' | 'preview' = 'checked'): string {
  const items = totals(counts)
  const description = (mode === 'preview' ? 'Preview · Manually entered counts · ' : '') + items.map(({ label, value }) => label + ' ' + value).join(' · ')
  const groups: string[] = []
  let last: ReceiptPath | undefined
  for (const path of drawReceipt(items, mode === 'preview')) {
    if (!last || path.ink !== last.ink || path.width !== last.width) {
      const paint = path.width ? 'fill="none" stroke="' + path.ink + '" stroke-width="' +
        path.width + '"' : 'fill="' + path.ink + '"'
      groups.push('<path ' + paint + ' d="')
      last = path
    }
    groups[groups.length - 1] += pathData(path)
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" role="img" width="' + cardWidth +
    '" height="' + cardHeight + '" viewBox="0 0 ' + cardWidth + ' ' + cardHeight +
    '" stroke-linejoin="round" stroke-linecap="round">' +
    '<title>Breakup Receipt · 分手交割单</title><desc>' + description + '</desc>' +
    groups.join('"/>') + '"/></svg>'
}
