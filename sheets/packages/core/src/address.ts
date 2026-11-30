import { MAX_COLS, MAX_ROWS } from './values'

/** Zero-based cell position. */
export interface CellPos {
  row: number
  col: number
}

/** Zero-based inclusive rectangle, normalised so r1 <= r2 and c1 <= c2. */
export interface RangePos {
  r1: number
  c1: number
  r2: number
  c2: number
}

export function colToLetters(col: number): string {
  let s = ''
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  }
  return s
}

/** Returns -1 when the letters are not a column name. */
export function lettersToCol(letters: string): number {
  let n = 0
  for (let i = 0; i < letters.length; i++) {
    const c = letters.charCodeAt(i) & ~32 // upper-case
    if (c < 65 || c > 90) return -1
    n = n * 26 + (c - 64)
  }
  return n === 0 ? -1 : n - 1
}

export function formatA1(row: number, col: number): string {
  return colToLetters(col) + (row + 1)
}

const A1_RE = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/

export function parseA1(text: string): CellPos | null {
  const m = A1_RE.exec(text)
  if (!m) return null
  const col = lettersToCol(m[1]!)
  const row = parseInt(m[2]!, 10) - 1
  if (col < 0 || col >= MAX_COLS || row < 0 || row >= MAX_ROWS) return null
  return { row, col }
}

export function parseA1Range(text: string): RangePos | null {
  const [a, b, extra] = text.split(':')
  if (a === undefined || extra !== undefined) return null
  const p = parseA1(a)
  const q = b === undefined ? p : parseA1(b)
  if (!p || !q) return null
  return normRange(p.row, p.col, q.row, q.col)
}

export function formatA1Range(r: RangePos): string {
  const a = formatA1(r.r1, r.c1)
  return r.r1 === r.r2 && r.c1 === r.c2 ? a : `${a}:${formatA1(r.r2, r.c2)}`
}

export function normRange(r1: number, c1: number, r2: number, c2: number): RangePos {
  return {
    r1: Math.min(r1, r2),
    c1: Math.min(c1, c2),
    r2: Math.max(r1, r2),
    c2: Math.max(c1, c2),
  }
}

export function rangeContains(r: RangePos, row: number, col: number): boolean {
  return row >= r.r1 && row <= r.r2 && col >= r.c1 && col <= r.c2
}

export function rangesIntersect(a: RangePos, b: RangePos): boolean {
  return a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2
}

/** Sheet names need quoting in references unless they are plain identifiers. */
export function quoteSheetName(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !parseA1(name)) return name
  return `'${name.replace(/'/g, "''")}'`
}
