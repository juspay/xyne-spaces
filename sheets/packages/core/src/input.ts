import { partsToSerial } from './dates'
import { formatGeneral } from './numfmt'
import { ERROR_CODES, isError, type Scalar } from './values'

/**
 * Interpretation of what a person types into a cell.
 *
 * The rule of thumb is Excel's: text that looks like a number, date, percent
 * or boolean becomes that type, and a leading apostrophe opts out.
 */
export interface ParsedInput {
  /** Formula text without the leading "=", when the input is a formula. */
  formula?: string
  value?: Scalar
  /** Number format the input implies ("5%" -> "0%"); apply only if the cell has none. */
  numFmt?: string
}

const NUMBER_RE = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?(?:[eE][+-]?\d+)?$/
const ISO_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
const SLASH_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/
const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/

export function parseInput(text: string): ParsedInput {
  if (text === '') return { value: null }
  if (text.startsWith('=') && text.length > 1) return { formula: text.slice(1) }
  if (text.startsWith("'")) return { value: text.slice(1) }

  const t = text.trim()
  if (t === '') return { value: text }

  const upper = t.toUpperCase()
  if (upper === 'TRUE') return { value: true }
  if (upper === 'FALSE') return { value: false }
  const code = ERROR_CODES.find((c) => c === upper)
  if (code) return { value: { error: code } }

  let body = t
  let numFmt: string | undefined
  let scale = 1
  if (body.endsWith('%')) {
    body = body.slice(0, -1).trim()
    scale = 0.01
    numFmt = body.includes('.') ? '0.00%' : '0%'
  } else {
    const m = /^([+-]?)([$€£₹])/.exec(body)
    if (m) {
      body = m[1]! + body.slice(m[0].length).trimStart()
      numFmt = `${m[2] === '$' ? '$' : `"${m[2]}"`}#,##0.00`
    }
  }
  if (/\d/.test(body) && NUMBER_RE.test(body)) {
    const n = parseFloat(body.replace(/,/g, ''))
    if (isFinite(n)) return numFmt ? { value: n * scale, numFmt } : { value: n }
  }

  let m = ISO_DATE_RE.exec(t)
  if (m) {
    const [y, mo, d] = [+m[1]!, +m[2]!, +m[3]!]
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const hasTime = m[4] !== undefined
      return {
        value: partsToSerial(y, mo, d, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)),
        numFmt: hasTime ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd',
      }
    }
  }
  m = SLASH_DATE_RE.exec(t)
  if (m) {
    const [mo, d] = [+m[1]!, +m[2]!]
    let y = +m[3]!
    if (m[3]!.length === 2) y += y < 30 ? 2000 : 1900
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return { value: partsToSerial(y, mo, d), numFmt: 'm/d/yyyy' }
  }
  m = TIME_RE.exec(t)
  if (m) {
    const [h, mi, s] = [+m[1]!, +m[2]!, +(m[3] ?? 0)]
    if (h < 24 && mi < 60 && s < 60) {
      return { value: (h * 3600 + mi * 60 + s) / 86400, numFmt: m[3] ? 'hh:mm:ss' : 'hh:mm' }
    }
  }
  return { value: text }
}

/**
 * The text to put in the editor for a literal value: the inverse of
 * parseInput, so that committing an untouched edit changes nothing.
 */
export function valueToInput(value: Scalar): string {
  if (value === null) return ''
  if (isError(value)) return value.error
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return formatGeneral(value).includes('E') ? String(value) : formatGeneral(value)
  // Text that would otherwise be re-read as another type keeps its apostrophe.
  const reparsed = parseInput(value)
  return reparsed.formula !== undefined || reparsed.value !== value ? `'${value}` : value
}
