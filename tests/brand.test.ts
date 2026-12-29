import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { exitPrint } from '../apps/observatory/src/mark.js'
import { exitMark, receiptLayout } from '../packages/cli/src/receipt.js'

const read = (path: string) => readFileSync(path,'utf8')
const icon = read('apps/observatory/public/mark.svg')
const hero = read('docs/hero.svg')
const card = read('docs/observatory-card.svg')

it('keeps the two silhouettes in sync on the 24-unit icon and the printed receipt', () => {
  expect(icon).toContain('viewBox="0 0 24 24"')
  const receipt = receiptLayout({sessions:0,skills:0,mcp:0,memoryChars:0,coveredLines:0})
  expect(exitMark).toHaveLength(2)
  for (const [i,shape] of exitMark.entries()) {
    expect(shape.flat().every(n=>n>=0 && n<=24)).toBe(true)
    const outline = 'M'+shape.map(p=>p.join(' ')).join(' ')+'Z'
    for (const art of [icon,card]) expect(art.includes(outline)).toBe(true)
    const points = shape.map(([x,y])=>[77+x*2.4,57+y*2.4])
    expect(receipt.some(p=>p.width===0 && p.ink===(i===0?'#e94820':'#171816') && JSON.stringify(p.points)===JSON.stringify(points))).toBe(true)
  }
})

it('takes the four labelled assets along in every view without implying native support for all clients', () => {
  for (const art of [exitPrint(),hero,card]) {
    expect([...art.matchAll(/data-lane="(\w+)"/g)].map(m=>m[1])).toEqual(['SESSIONS','SKILLS','MCP','MEMORY'])
    expect(art.includes('ANTHROPIC')).toBe(true)
    expect(art.includes('M'+exitMark[0]!.map(p=>p.join(' ')).join(' ')+'Z')).toBe(true)
    expect(art.includes('#ff5425')).toBe(true)
  }
  expect(hero.includes('Codex / OpenCode')).toBe(true)
  expect(hero.includes('Codex / Gemini CLI / Cursor')).toBe(true)
  for (const art of [exitPrint(),icon,hero,card,read('docs/receipt.svg')]) {
    expect(/<(?:script|image|use|foreignObject|style|a)\b|(?:href|on\w+)\s*=|url\((?!#)|NaN|undefined|<!/i.test(art)).toBe(false)
  }
})

it('ties the public example to a dated subset of repository evidence, separate from the live view', () => {
  const sample = JSON.parse(read('docs/observatory-sample.json'))
  const names = new Set<string>()
  let stars = 0
  for (const row of sample.repositories) {
    expect(row.repo).toMatch(/^[\w.-]+\/[\w.-]+$/)
    expect(row.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(row.licensePath).toMatch(/(?:^|\/)LICEN[CS]E\b/i)
    expect(Number.isSafeInteger(row.stars) && row.stars >= 0).toBe(true)
    expect(Date.parse(row.verifiedAt)).toBeLessThanOrEqual(Date.parse(sample.asOf))
    names.add(row.repo)
    stars += row.stars
  }
  expect(names.size).toBe(sample.repositories.length)
  expect(card.includes('>'+names.size+'</text>')).toBe(true)
  expect(card.includes(stars.toLocaleString('en-US')+' stars')).toBe(true)
  expect(card.includes(sample.lastScan.slice(0,16).replace('T',' ')+' UTC')).toBe(true)
  expect(exitPrint().includes(sample.repositories[0].repo)).toBe(false)
})
