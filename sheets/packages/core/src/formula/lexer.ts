import { colToLetters, lettersToCol, quoteSheetName } from '../address'
import { ERROR_CODES, MAX_COLS, MAX_ROWS, type ErrorCode } from '../values'

/**
 * Lexical grammar of Excel formulas.
 *
 * The lexer lives in `core` rather than in the engine because three layers
 * need to find references in formula text without evaluating anything: the
 * engine (to parse), the XLSX reader (to expand shared formulas) and the
 * collaborative model (to anchor references to stable row/column ids).
 *
 * A whole reference, including its sheet prefix and both ends of a range, is
 * one token. That keeps "find every reference and rewrite it" a matter of
 * splicing token spans, with all other text preserved byte for byte.
 */

/** One end of a reference. `null` on an axis means "the whole axis" (A:A, 1:1). */
export interface RefPoint {
  row: number | null
  col: number | null
  rowAbs: boolean
  colAbs: boolean
}

export interface RefToken {
  type: 'ref'
  /** Unquoted sheet name, when the reference is qualified. */
  sheet?: string
  a: RefPoint
  /** Present for ranges. Not normalised: B2:A1 lexes as written. */
  b?: RefPoint
  start: number
  end: number
}

export type OpSymbol = '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<=' | '>=' | '<' | '>' | '%'

export type Token =
  | { type: 'number'; value: number; start: number; end: number }
  | { type: 'string'; value: string; start: number; end: number }
  | { type: 'bool'; value: boolean; start: number; end: number }
  | { type: 'error'; value: ErrorCode; start: number; end: number }
  | RefToken
  /** Function name; the following token is always '('. */
  | { type: 'func'; value: string; start: number; end: number }
  /** Defined name (or anything identifier-shaped that is not a function). */
  | { type: 'name'; value: string; start: number; end: number }
  | { type: 'op'; value: OpSymbol; start: number; end: number }
  | { type: 'punct'; value: '(' | ')' | ',' | ';' | '{' | '}'; start: number; end: number }
  | { type: 'ws'; start: number; end: number }

export class FormulaSyntaxError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(message)
    this.name = 'FormulaSyntaxError'
  }
}

const NUMBER_RE = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
const WS_RE = /\s+/y
// Bounded at the 31-character sheet name limit: unbounded, a long run with no `!` is quadratic.
const SHEET_RE = /(?:'((?:[^']|''){1,31})'|([A-Za-z0-9_. -￿]{1,31}))!/y
const CELL_RE = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/y
const COL_RANGE_RE = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/y
const ROW_RANGE_RE = /(\$?)(\d{1,7}):(\$?)(\d{1,7})/y
const IDENT_RE = /[A-Za-z_\\ -￿][A-Za-z0-9_.\\ -￿]*/y
const IDENT_CHAR_RE = /[A-Za-z0-9_.\\ -￿]/
const OPS: readonly OpSymbol[] = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', '%']

function matchAt(re: RegExp, src: string, pos: number): RegExpExecArray | null {
  re.lastIndex = pos
  return re.exec(src)
}

function cellPoint(m: RegExpExecArray, i: number): RefPoint | null {
  const col = lettersToCol(m[i + 1]!)
  const row = parseInt(m[i + 3]!, 10) - 1
  if (col < 0 || col >= MAX_COLS || row < 0 || row >= MAX_ROWS) return null
  return { row, col, rowAbs: m[i + 2] === '$', colAbs: m[i] === '$' }
}

/**
 * Try to read a reference body (no sheet prefix) at `pos`.
 * Returns the points and the end offset, or null if the text is not a reference.
 */
function lexRefBody(src: string, pos: number): { a: RefPoint; b?: RefPoint; end: number } | null {
  let m = matchAt(CELL_RE, src, pos)
  if (m) {
    const a = cellPoint(m, 1)
    let end = pos + m[0].length
    if (a) {
      if (src[end] === ':') {
        const m2 = matchAt(CELL_RE, src, end + 1)
        const b = m2 && cellPoint(m2, 1)
        if (m2 && b && !isIdentChar(src[end + 1 + m2[0].length])) {
          return { a, b, end: end + 1 + m2[0].length }
        }
      }
      // "A1" must not be the prefix of a longer identifier (LOG10, A1B) or a call.
      if (!isIdentChar(src[end]) && src[end] !== '(') return { a, end }
    }
    end = 0
  }
  m = matchAt(COL_RANGE_RE, src, pos)
  if (m) {
    const c1 = lettersToCol(m[2]!)
    const c2 = lettersToCol(m[4]!)
    const end = pos + m[0].length
    if (c1 >= 0 && c2 >= 0 && c1 < MAX_COLS && c2 < MAX_COLS && !isIdentChar(src[end]) && src[end] !== '(') {
      return {
        a: { row: null, col: c1, rowAbs: false, colAbs: m[1] === '$' },
        b: { row: null, col: c2, rowAbs: false, colAbs: m[3] === '$' },
        end,
      }
    }
  }
  m = matchAt(ROW_RANGE_RE, src, pos)
  if (m) {
    const r1 = parseInt(m[2]!, 10) - 1
    const r2 = parseInt(m[4]!, 10) - 1
    const end = pos + m[0].length
    if (r1 >= 0 && r2 >= 0 && r1 < MAX_ROWS && r2 < MAX_ROWS && !isIdentChar(src[end])) {
      return {
        a: { row: r1, col: null, rowAbs: m[1] === '$', colAbs: false },
        b: { row: r2, col: null, rowAbs: m[3] === '$', colAbs: false },
        end,
      }
    }
  }
  return null
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && IDENT_CHAR_RE.test(ch)
}

/** Tokenise formula text (without the leading "="). Throws FormulaSyntaxError. */
export function tokenize(src: string): Token[] {
  const out: Token[] = []
  let pos = 0
  while (pos < src.length) {
    const ch = src[pos]!
    const start = pos

    let m = matchAt(WS_RE, src, pos)
    if (m) {
      pos += m[0].length
      out.push({ type: 'ws', start, end: pos })
      continue
    }

    if (ch === '"') {
      let value = ''
      pos++
      for (;;) {
        if (pos >= src.length) throw new FormulaSyntaxError('Unterminated string', start)
        if (src[pos] === '"') {
          if (src[pos + 1] === '"') {
            value += '"'
            pos += 2
            continue
          }
          pos++
          break
        }
        value += src[pos++]
      }
      out.push({ type: 'string', value, start, end: pos })
      continue
    }

    if (ch === '#') {
      const upper = src.slice(pos, pos + 8).toUpperCase()
      const code = ERROR_CODES.find((c) => upper.startsWith(c))
      if (!code) throw new FormulaSyntaxError('Unknown error literal', start)
      pos += code.length
      out.push({ type: 'error', value: code, start, end: pos })
      continue
    }

    // Sheet-qualified reference: Sheet1!A1, 'My Sheet'!A:B
    m = matchAt(SHEET_RE, src, pos)
    if (m) {
      const bodyStart = pos + m[0].length
      const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2]!
      if (src.startsWith('#REF!', bodyStart)) {
        pos = bodyStart + 5
        out.push({ type: 'error', value: '#REF!', start, end: pos })
        continue
      }
      const body = lexRefBody(src, bodyStart)
      if (body) {
        pos = body.end
        out.push({ type: 'ref', sheet, a: body.a, ...(body.b ? { b: body.b } : {}), start, end: pos })
        continue
      }
      if (m[1] !== undefined) throw new FormulaSyntaxError('Expected a reference after sheet name', bodyStart)
      // Otherwise fall through: it was not a sheet prefix after all.
    }

    // Unqualified reference. Row ranges ("1:3") must be tried before numbers.
    if (ch === '$' || /[A-Za-z0-9]/.test(ch)) {
      const body = lexRefBody(src, pos)
      if (body) {
        pos = body.end
        out.push({ type: 'ref', a: body.a, ...(body.b ? { b: body.b } : {}), start, end: pos })
        continue
      }
    }

    m = matchAt(NUMBER_RE, src, pos)
    if (m) {
      pos += m[0].length
      out.push({ type: 'number', value: parseFloat(m[0]), start, end: pos })
      continue
    }

    m = matchAt(IDENT_RE, src, pos)
    if (m) {
      pos += m[0].length
      const text = m[0]
      // Peek past whitespace: "SUM (A1)" is still a call.
      let peek = pos
      while (src[peek] === ' ') peek++
      const upper = text.toUpperCase()
      if (src[peek] === '(') {
        out.push({ type: 'func', value: upper.replace(/^_XLFN\.(_XLWS\.)?/, ''), start, end: pos })
      } else if (upper === 'TRUE' || upper === 'FALSE') {
        out.push({ type: 'bool', value: upper === 'TRUE', start, end: pos })
      } else {
        out.push({ type: 'name', value: text, start, end: pos })
      }
      continue
    }

    const op = OPS.find((o) => src.startsWith(o, pos))
    if (op) {
      pos += op.length
      out.push({ type: 'op', value: op, start, end: pos })
      continue
    }

    if ('(),;{}'.includes(ch)) {
      pos++
      out.push({ type: 'punct', value: ch as '(' | ')' | ',' | ';' | '{' | '}', start, end: pos })
      continue
    }

    throw new FormulaSyntaxError(`Unexpected character "${ch}"`, pos)
  }
  return out
}

function formatPoint(p: RefPoint): string {
  return (
    (p.col === null ? '' : (p.colAbs ? '$' : '') + colToLetters(p.col)) +
    (p.row === null ? '' : (p.rowAbs ? '$' : '') + (p.row + 1))
  )
}

/** Render a reference back to A1 text. */
export function formatRef(ref: Pick<RefToken, 'sheet' | 'a' | 'b'>): string {
  const prefix = ref.sheet === undefined ? '' : quoteSheetName(ref.sheet) + '!'
  return prefix + formatPoint(ref.a) + (ref.b ? ':' + formatPoint(ref.b) : '')
}

/**
 * Rewrite every reference in a formula, leaving all other text untouched.
 * `fn` returns the replacement text, or undefined to keep the original.
 * Text that does not lex is returned unchanged.
 */
export function mapRefs(formula: string, fn: (ref: RefToken) => string | undefined): string {
  let tokens: Token[]
  try {
    tokens = tokenize(formula)
  } catch {
    return formula
  }
  let out = ''
  let last = 0
  for (const t of tokens) {
    if (t.type !== 'ref') continue
    const replacement = fn(t)
    if (replacement === undefined) continue
    out += formula.slice(last, t.start) + replacement
    last = t.end
  }
  return out + formula.slice(last)
}

function shiftPoint(p: RefPoint, dRow: number, dCol: number): RefPoint | null {
  const row = p.row === null || p.rowAbs ? p.row : p.row + dRow
  const col = p.col === null || p.colAbs ? p.col : p.col + dCol
  if (row !== null && (row < 0 || row >= MAX_ROWS)) return null
  if (col !== null && (col < 0 || col >= MAX_COLS)) return null
  return { row, col, rowAbs: p.rowAbs, colAbs: p.colAbs }
}

/**
 * Move a formula as copy/paste and fill do: relative parts of each reference
 * shift by the offset, absolute ($) parts stay. A reference pushed off the
 * grid becomes #REF!.
 */
export function shiftFormula(formula: string, dRow: number, dCol: number): string {
  if (dRow === 0 && dCol === 0) return formula
  return mapRefs(formula, (ref) => {
    const a = shiftPoint(ref.a, dRow, dCol)
    const b = ref.b ? shiftPoint(ref.b, dRow, dCol) : undefined
    if (!a || b === null) return '#REF!'
    return formatRef({ ...(ref.sheet !== undefined ? { sheet: ref.sheet } : {}), a, ...(b ? { b } : {}) })
  })
}
