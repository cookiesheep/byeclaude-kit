// The website and the printable banner share the same three inks, fist and stickers.
import { exitMark } from '../../../packages/cli/src/receipt.js'

export const ink = '#121211'
export const paper = '#fff6df'
export const vermilion = '#ff5425'
export const yellow = '#ffda38'
export const mono = "ui-monospace,'Cascadia Mono','Liberation Mono',Consolas,monospace"
const bold = "'Arial Black','Arial','Liberation Sans',sans-serif"

export function halftone(id: string, color: string) {
  return `<defs><pattern id="${id}" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(29)">
    <circle cx="1.75" cy="1.75" r="1.35" fill="${color}"/></pattern></defs>`
}

export function typeset(x: number, y: number, label: string, size: number, color: string) {
  return `<text transform="translate(${x} ${y})" text-anchor="middle" font-family="${bold}" font-size="${size}" letter-spacing="-.4" font-weight="900" stroke="${color}" stroke-width=".4" fill="${color}">${label}</text>`
}

// A black flight case. Independent, hand-lettered labels follow the tilt of the lid.
export function caseArt() {
  const labels: [string,number,number,number,number,string][] = [
    ['SESSIONS',-55,-26,-6,135,paper],
    ['SKILLS',71,-32,7,94,yellow],
    ['MCP',-81,29,7,80,vermilion],
    ['MEMORY',45,26,-5,145,paper],
  ]
  const stickers = labels.map(([label,x,y,angle,w,color])=>
    `<g transform="translate(${x} ${y}) rotate(${angle})" data-lane="${label}">
      <path fill="${color}" d="M-${w/2}-20h${w-6}l6 7v33H-${w/2}Z"/>
      ${typeset(0,8,label,21,ink)}
    </g>`).join('')
  return `<g>
    <path d="M-58-77v-40q0-24 24-24h68q24 0 24 24v40" fill="none" stroke="${paper}" stroke-width="28"/>
    <path d="M-58-77v-40q0-24 24-24h68q24 0 24 24v40" fill="none" stroke="${ink}" stroke-width="16"/>
    <path d="M-142-88H142q19 0 19 19V65q0 25-22 25H-139q-22 0-22-24V-68q0-20 19-20Z" fill="${ink}" stroke="${paper}" stroke-width="9"/>
    <g stroke="${paper}" stroke-width="4" fill="none">
      <path d="M-144-46q22 0 22-23H122q0 23 22 23V47q-22 0-22 24H-122q0-24-22-24Z"/>
      <path d="M-149-73h7m284 0h7M-149 74h7m284 0h7"/>
    </g>
    <path d="M-144 42H144V49L123 68H-120L-144 48Z" fill="url(#case-hatch)"/>
    <path d="M-99-88h28v17h-28zM71-88h28v17H71z" fill="${paper}"/>
    <path d="M-109 91v9h23v-9M85 91v9h23v-9" stroke="${paper}" fill="${ink}" stroke-width="5"/>
    ${stickers}
  </g>`
}

// A sleeve, cuff and fingers wrapped around the handle, all drawn with cut-paper outlines.
export function grip() {
  return `<g stroke-linejoin="round" transform="translate(0 -17)">
    <path d="M28-148L92-273L230-244L80-111Z" fill="none" stroke="${paper}" stroke-width="21"/>
    <path d="M28-148L92-273L230-244L80-111Z" fill="${vermilion}" stroke="${ink}" stroke-width="7"/>
    <path d="M30-150L102-251L69-186L157-234L78-156L148-186L78-115Z" fill="${ink}"/>
    <path d="M48-155L97-256L209-229L81-120Z" fill="url(#sleeve-hatch)"/>
    <path d="M10-151L37-206L103-164L69-109Z" fill="${paper}" stroke="${ink}" stroke-width="8"/>
    <path d="M22-152L41-190L93-160L66-117Z" fill="${ink}"/>
    <path d="M-63-126L-49-161L-13-184L35-179L68-148L54-104L39-91L-38-98Z"
      fill="${paper}" stroke="${ink}" stroke-width="7"/>
    <path d="M-41-123L-43-150L-21-171L-11-148L33-170L31-148L63-145L53-109L27-98L-27-115Z" fill="${ink}"/>
    <path d="M-52-129L-49-145Q-43-158-32-153L-27-147L-23-137L-28-107Q-34-96-43-100L-52-113Z
      M-30-130L-24-151Q-16-164-5-155L0-144L-3-107Q-9-95-19-101L-28-111Z
      M-4-130L0-149Q6-161 17-152L22-142L19-106Q13-94 3-100L-6-112Z
      M20-128L23-145Q30-156 40-147L47-135L42-110Q36-99 26-103L19-115Z"
      fill="${paper}" stroke="${ink}" stroke-width="5.7"/>
    <path d="M-40-110l7-10-3 15-7-4zM-18-113l9-9-3 16-6-3zM5-111l10-9-4 15-7-2zM29-113l10-9-5 15-6-3z" fill="${ink}"/>
    <path d="M-4-175L-35-172L-62-151L-66-123Q-55-113-48-126L-42-142L-20-150L-8-149L14-157"
      fill="${paper}" stroke="${ink}" stroke-width="6"/>
    <path d="M-12-166L11-163L-15-156L-35-152Z" fill="${ink}"/>
  </g>`
}

export function torn(width: number, height: number, color: string) {
  const edge = Array.from({length:20},(_,i)=>[3.6*Math.sin(i*83),height*i/20] as const)
  const d = [...edge,...edge.toReversed().map(([x,y])=>[width+x,y])].map(([x,y])=>Math.round(x)+' '+Math.round(y)).join(' ')
  return `<path fill="${color}" d="M${d}Z"/>`
}

export function crossedBurst() {
  return `<g transform="rotate(-8)">
    <path fill="${vermilion}" d="M${exitMark[0]!.map(p=>p.join(' ')).join(' ')}Z"/>
    <g transform="translate(6.4 6.4) scale(.74)"><path d="M-0.4 3L2 2L3-1L4 0L12 9L22-1L21.4 1L23.7-.3L23 1.8L25 1L14.2 12L25.5 22L23 21.4L24 23L21.9 22.7L22.8 24.4L11.8 14.5L2.5 25.3L3 23.6L.3 24.7L1.1 22.8L-1.2 23.5L9.3 11.6L-1.3 1.9Z"
      paint-order="stroke" fill="${ink}" stroke="${paper}" stroke-width="1.55" stroke-linejoin="round"/>
    <path d="M-1 1l8 7M3-1l4 4M21.9 3.7l3-3.6M17 16l8.6 7.8M7 20l-6 6" stroke="${ink}" stroke-width=".28"/>
    <path d="M1.2 3.1l4.9 4.6M16.8 5.6L21.8 1M.8 23.6l5.3-5.4M21 20.2l3.7 3" stroke="${paper}" stroke-width=".13"/>
    <path d="M5.4 5.4L1 .8M19.8 20.8l2.4 2.4M3.1 21.6l2.6-2.9" stroke="${paper}" stroke-width=".21"/></g>
  </g>`
}


export function exitPrint() {
  return `<svg xmlns="http://www.w3.org/2000/svg" class="orbit" viewBox="0 0 620 264" fill="none" aria-hidden="true">
    ${halftone('sleeve-hatch',ink)}${halftone('case-hatch',paper)}
    <path d="M2 76L275 0L204 46L14 232Z M247 245L596 59L557 211Z" fill="url(#case-hatch)" opacity=".3"/>
    <g transform="translate(17 56) scale(7.45)">${crossedBurst()}</g>
    <g transform="translate(28 198) rotate(4)">${torn(169,36,paper)}${typeset(84,24,'ANTHROPIC',21,ink)}</g>
    <g transform="translate(216 125) rotate(-6)">
      <path d="M7-20H76L71-37L116 0 71 40 76 20H0Z" fill="${yellow}"/>
      <path d="M9-40L32-34M20-62L38-47M11 41L40 33" stroke="${paper}" stroke-width="4"/>
      ${typeset(49,8,'EXIT',23,ink)}
    </g>
    <g transform="translate(466 163) rotate(7) scale(.79)">
      ${caseArt()}${grip()}
    </g>
  </svg>`
}
