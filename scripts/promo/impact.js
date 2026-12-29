'use strict'
// A lino-cut fist. Four folded fingers, the thumb, palm, sleeve and speed lines are separate plates.
// The point of contact is the paper over the interrupted terminal, never a person.
function fist(x,y,scale,angle,velocity=0) {
  const edge = (d,c,w=13) => path(d,c,`stroke="${K}" stroke-width="${w}" stroke-linejoin="bevel"`)
  const outside='M-216-35L-222-151L-199-191L-139-197L-120-233L-58-246L-39-231L-18-269L44-277L74-247L99-261L148-249L173-204L169-121L205-89L242-16L230 75L177 166L155 213L157 232L199 218L308 920H-316L-173 244L-139 238L-120 179L-179 100Z'
  const halo=path(outside,P,'stroke="'+P+'" stroke-width="38" stroke-linejoin="round"')
  const cloth=edge('M-163 255L195 207L351 980H-343Z',O,18)
    +path('M-146 304L191 263L305 769L-282 899Z',dot('grid'))
    +path('M-157 309L-55 290L-140 510L-27 405L-149 681L-13 522L-104 951H-345ZM151 268L194 284L343 871L242 823L140 503L216 605ZM-34 320L81 293L23 421L-7 404L-83 508Z',K)
    +path('M-207 611L-166 421L-183 428L-130 318L-149 435ZM100 359L155 552L127 529L163 673L130 599L144 656L83 410Z',P)
  const palm=edge('M-209-92L-148-136L132-142L193-103L235-18L229 68L180 154L143 211L152 269L-124 309L-116 181L-173 101Z',P,18)
    +path('M-214-105L180-171L204 18L157 147L122 215L100 182L97 245L72 218L27 265L-87 295L-58 210L-102 221L-171 117Z',K)
    +path('M-188-8L-99 37L-24 51L-89 64L-31 105L62 75L-33 161L-107 127L-159 75Z',P)
    +path('M-161 50L-96 80L-60 124L-136 88Z',dot('dots'))
    +path('M-116 240L-92 153L-42 185L2 162L24 133L-8 205L-51 242L-35 198L-72 218Z',P)
  const knuckles=[
    ['M-215-26L-225-143L-205-186L-151-195L-123-172L-111-93L-109-18L-130 10L-170 15Z',
      'M-218-121L-205-150L-191-76L-171-52L-161-79L-145-38L-116-70L-119-12L-139 6L-172 4L-206-30Z',
      'M-199-159L-181-177L-154-177L-174-166L-162-146Z'],
    ['M-134-187L-119-224L-62-239L-35-222L-26-159L-25-21L-50 12L-99 3L-122-29L-131-95Z',
      'M-131-177L-109-131L-103-64L-72-30L-70-62L-55-49L-47-118L-30-73L-27-10L-61 5L-95-1L-118-27Z',
      'M-116-185L-96-216L-62-223L-89-208L-78-195Z'],
    ['M-35-225L-18-260L39-271L65-248L73-196L61-51L30-19L-18-21L-35-58Z',
      'M-31-216L-16-165L-10-114L13-98L18-128L38-98L66-143L59-41L18 1L-27-25Z',
      'M-17-228L-6-248L36-252L17-238L21-223L7-231Z'],
    ['M67-214L89-250L140-242L165-203L170-105L140-65L76-57L63-120Z',
      'M70-201L89-169L90-146L118-147L123-165L158-156L160-75L70-69Z',
      'M85-212L99-231L130-223L128-205L111-217Z']
  ].map(([outline,shadow,crease])=>edge(outline,P,13)+path(shadow+crease,K)).join('')
  const thumb=edge('M218 66L235-11L198-89L138-136L101-132L6-88L-2-54L10-23L47-7L85-11L122-34L88-17L51 8L33 47L47 113L75 148L123 170L176 147Z',P,15)
    +path('M198-72L172-74L143-100L104-108L33-81L118-122L144-123ZM13-64L55-85L76-49L50-64L25-54L30-36Z',K)
    +path('M60 94L54 59L72 21L114-15L151-17L123-8L112 10L138 15L92 22L73 51ZM229-18L218 64L174 143L113 162L86 137L148 128L119 123L162 90L150 116L189 61L203 1Z',K)
    +path('M155-97L196-51L210 1L170 83L125 118L83 117L143 69L166 8Z',dot('dots'))
  const cuff=edge('M-146 192L163 156L195 277L-175 321Z',P,18)
    +path('M-136 222L149 186L166 258L-151 295Z',K)
    +path('M-97 247L58 225L36 240L71 239L-25 257L-120 263Z',P)
    +point(129,223,19,Y)+point(129,223,6,K)
  const speed=velocity>0?path(`M-281 -50L-350 ${400+velocity*550}L-284 300ZM-308 51L-534 ${789*velocity}L-369 298ZM274 -92L365 ${377+velocity*190}L329 119ZM291 115L512 770L313 349Z`,K):''
  return group(tr(x,y,angle,scale),speed+halo+cloth+palm+knuckles+thumb+cuff)
}


// Broken ink, saw-toothed paper and three separate centres of attention on the same stroke.
function pressure(x,y,scale,color,seed) {
  const r=random(seed)
  const pts=[]
  for (let i=0;i<48;i++) {
    const a=i*Math.PI/24
    const radius=(i%2?0.36+.14*r():.52+.62*r())*scale
    pts.push([Math.round(x+Math.cos(a)*radius),Math.round(y+Math.sin(a)*radius)])
  }
  return path('M'+pts.map(p=>p.join(' ')).join(' ')+'Z',color)
}
function chips(x,y,age,area) {
  const r=random(24781)
  const progress=ease(cut(age/13))
  return Array.from({length:38},(_,i)=>{
    const angle=360*(i+r())/38
    const radius=area*(.51+r()*.36+(.46+.73*r())*progress)
    const ax=x+radius*Math.cos(angle*Math.PI/180)
    const ay=y+radius*Math.sin(angle*Math.PI/180)+progress**4*240
    const col=[K,Y,K,P,K,O][i%6]
    return group(tr(ax,ay,angle+progress*(520*r()-260),(.25+r())*(1-progress*.7)),
      path(i%3===1?'M-29-13L22-27L54 11L19 7L-24 29Z':'M-68 9L56-24L22 14Z',col))
  }).join('')
}
