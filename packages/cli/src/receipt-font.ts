// A six-by-eight pen plotter alphabet. Each digit pair is a point; | lifts the pen.
// All marks are our own so the card needs no installed font, browser or web request.
const alphabet: Record<string, string> = {
  A: '08 02 20 40 62 68|05 65',
  B: '08 00 50 61 63 54 04|54 65 67 58 08',
  C: '61 50 10 01 07 18 58 67',
  D: '00 40 62 66 48 08 00',
  E: '60 00 08 68|04 54',
  F: '60 00 08|04 54',
  G: '61 50 10 01 07 18 58 67 64 34',
  H: '00 08|04 64|60 68',
  I: '10 50|30 38|18 58',
  J: '60 66 48 18 07',
  K: '00 08|60 05|23 68',
  L: '00 08 68',
  M: '08 00 34 60 68',
  N: '08 00 68 60',
  O: '10 50 61 67 58 18 07 01 10',
  P: '08 00 50 61 63 54 04',
  Q: '10 50 61 67 58 18 07 01 10|46 68',
  R: '08 00 50 61 63 54 04|34 68',
  S: '61 50 10 01 03 14 54 65 67 58 18 07',
  T: '00 60|30 38',
  U: '00 07 18 58 67 60',
  V: '00 04 38 64 60',
  W: '00 08 34 68 60',
  X: '00 68|60 08',
  Y: '00 34 60|34 38',
  Z: '00 60 08 68',
  '0': '20 40 62 66 48 28 06 02 20|16 52',
  '1': '02 30 38|08 68',
  '2': '01 10 50 61 63 05 08 68',
  '3': '00 60 34 54 65 67 58 18 07',
  '4': '60 05 65|50 58',
  '5': '60 00 04 54 65 67 58 18 07',
  '6': '60 20 02 07 18 58 67 65 54 04',
  '7': '00 60 28',
  '8': '14 03 01 10 50 61 63 54 14 05 07 18 58 67 65 54',
  '9': '64 14 03 01 10 50 61 66 48 08',
  '-': '14 54',
  ',': '37 39 29',
  '.': '38 38',
  '/': '60 08',
  '*': '10 54|50 14|30 34',
  ' ': '',
}

// Heading strokes in a twenty-unit square.
const heading: Record<string, string> = {
  分: '71 44 26 08|d1 g5 k8|49 f9 ef dh bi 9h|89 7d 5g 2i',
  手: 'g1 b2 33|37 h7|1b jb|a3 ah 9i 6i',
  交: '91 b3|14 j4|76 49 2a|d6 g8 ia|79 9d eg ji|d9 bd 8g 1i',
  割: '60 71|13 12 d2 d4|46 b6|38 c8|1b db|74 7b|3j 3e be bj|3i bi|g4 gf|j1 ji ij gj',
  单: '51 73|f1 d3|34 h4 hc 3c 34|38 h8|1f jf|a4 aj',
}

export type Point = [number, number]

function decode(value: string): Point[][] {
  if (!value) return []
  return value.split('|').map(stroke => stroke.split(' ').map(p => [
    Number.parseInt(p[0]!, 21), Number.parseInt(p[1]!, 21),
  ]))
}

const glyphs = new Map(Object.entries({ ...alphabet, ...heading })
  .map(([letter, points]) => [letter, decode(points)]))

export function glyph(letter: string): Point[][] {
  const shape = glyphs.get(letter)
  if (!shape) throw new Error('Missing receipt glyph')
  return shape
}
