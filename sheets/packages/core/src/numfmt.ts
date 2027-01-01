import { serialToParts } from './dates'
import { isError, type Scalar } from './values'

/**
 * Excel number-format codes ("#,##0.00", "0%", "yyyy-mm-dd", ...).
 *
 * A code has up to four sections separated by ";" - positive, negative, zero,
 * text. Each section is compiled once into a small list of parts and cached,
 * because the renderer calls this for every visible cell on every frame.
 *
 * Supported: digit placeholders (0 # ?), decimal point, thousands separator
 * and scaling commas, percent, exponent, quoted and escaped literals, "_" and
 * "*" spacing, colour and locale brackets (parsed, colour exposed), dates and
 * times including elapsed [h]. Fractions ("# ?/?") fall back to General.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

type Part =
  | { k: 'lit'; s: string }
  | { k: 'num' } // marks where the formatted number goes
  | { k: 'text' } // "@"
  | { k: 'date'; t: string } // y yy yyyy m mm mmm mmmm d dd ddd dddd h hh M MM s ss [h] [m] [s] ampm a/p

interface Section {
  parts: Part[]
  kind: 'number' | 'date' | 'text' | 'general'
  color?: string
  // number layout
  intZeros: number
  decZeros: number
  decDigits: number
  grouping: boolean
  scale: number // number of trailing commas
  percent: number // count of % signs
  expDigits: number // 0 = no exponent
  expPlus: boolean
  hour12: boolean
  hasFractionSyntax: boolean
}

const COLORS: Record<string, string> = {
  black: '#000000',
  blue: '#0000FF',
  cyan: '#00FFFF',
  green: '#008000',
  magenta: '#FF00FF',
  red: '#FF0000',
  white: '#FFFFFF',
  yellow: '#FFFF00',
}

function splitSections(code: string): string[] {
  const out: string[] = []
  let cur = ''
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!
    if (ch === '"') {
      const j = code.indexOf('"', i + 1)
      const end = j < 0 ? code.length : j
      cur += code.slice(i, end + 1)
      i = end
    } else if (ch === '\\') {
      cur += ch + (code[i + 1] ?? '')
      i++
    } else if (ch === '[') {
      const j = code.indexOf(']', i)
      const end = j < 0 ? code.length : j
      cur += code.slice(i, end + 1)
      i = end
    } else if (ch === ';') {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out
}

function compileSection(code: string): Section {
  const s: Section = {
    parts: [],
    kind: 'general',
    intZeros: 0,
    decZeros: 0,
    decDigits: 0,
    grouping: false,
    scale: 0,
    percent: 0,
    expDigits: 0,
    expPlus: false,
    hour12: false,
    hasFractionSyntax: false,
  }
  const lit = (text: string) => {
    const last = s.parts[s.parts.length - 1]
    if (last && last.k === 'lit') last.s += text
    else s.parts.push({ k: 'lit', s: text })
  }
  let sawNum = false
  let afterDot = false
  let numPlaced = false
  const placeNum = () => {
    if (!numPlaced) {
      s.parts.push({ k: 'num' })
      numPlaced = true
    }
    sawNum = true
  }
  const lower = code.toLowerCase()
  if (lower.trim() === 'general' || code === '') {
    return s
  }
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!
    const lc = lower[i]!
    if (ch === '"') {
      const j = code.indexOf('"', i + 1)
      const end = j < 0 ? code.length : j
      lit(code.slice(i + 1, end))
      i = end
    } else if (ch === '\\') {
      lit(code[++i] ?? '')
    } else if (ch === '_') {
      lit(' ')
      i++
    } else if (ch === '*') {
      i++ // repeat-fill character: no fixed width to fill, so drop it
    } else if (ch === '[') {
      const j = code.indexOf(']', i)
      const end = j < 0 ? code.length : j
      const inner = code.slice(i + 1, end)
      const il = inner.toLowerCase()
      if (il === 'h' || il === 'hh' || il === 'm' || il === 'mm' || il === 's' || il === 'ss') {
        s.parts.push({ k: 'date', t: `[${il[0]}]` })
      } else if (COLORS[il]) {
        s.color = COLORS[il]
      } else if (inner.startsWith('$')) {
        // [$€-407]: currency symbol then locale id
        const sym = inner.slice(1).split('-')[0]
        if (sym) lit(sym)
      }
      i = end
    } else if (ch === '0' || ch === '#' || ch === '?') {
      placeNum()
      if (afterDot) {
        s.decDigits++
        if (ch !== '#') s.decZeros = s.decDigits
      } else if (ch !== '#') s.intZeros++
    } else if (ch === '.' && !s.parts.some((p) => p.k === 'date')) {
      placeNum()
      afterDot = true
    } else if (ch === ',' && sawNum) {
      // Between digits it groups thousands; trailing, it scales by 1000.
      const rest = code.slice(i + 1)
      if (/^[,]*[0#?]/.test(rest)) s.grouping = true
      else s.scale++
    } else if (ch === '%') {
      s.percent++
      lit('%')
    } else if (lc === 'e' && (code[i + 1] === '+' || code[i + 1] === '-') && sawNum) {
      s.expPlus = code[i + 1] === '+'
      let j = i + 2
      while (code[j] === '0' || code[j] === '#' || code[j] === '?') j++
      s.expDigits = Math.max(1, j - (i + 2))
      i = j - 1
    } else if (ch === '@') {
      s.parts.push({ k: 'text' })
    } else if ('ymdhs'.includes(lc)) {
      let j = i
      while (lower[j] === lc) j++
      s.parts.push({ k: 'date', t: lc.repeat(j - i) })
      i = j - 1
    } else if (lower.startsWith('am/pm', i)) {
      s.parts.push({ k: 'date', t: 'ampm' })
      s.hour12 = true
      i += 4
    } else if (lower.startsWith('a/p', i)) {
      s.parts.push({ k: 'date', t: 'a/p' })
      s.hour12 = true
      i += 2
    } else if (ch === '/' && sawNum) {
      s.hasFractionSyntax = true
    } else {
      lit(ch)
    }
  }

  const hasDate = s.parts.some((p) => p.k === 'date')
  if (hasDate) {
    s.kind = 'date'
    // "m" means minutes when it follows hours or precedes seconds.
    const dates = s.parts.filter((p): p is Extract<Part, { k: 'date' }> => p.k === 'date')
    dates.forEach((p, idx) => {
      if (p.t !== 'm' && p.t !== 'mm') return
      const prev = dates[idx - 1]?.t ?? ''
      const next = dates[idx + 1]?.t ?? ''
      if (prev.startsWith('h') || prev === '[h]' || next.startsWith('s')) p.t = p.t === 'm' ? 'M' : 'MM'
    })
  } else if (sawNum && !s.hasFractionSyntax) s.kind = 'number'
  else if (s.parts.some((p) => p.k === 'text')) s.kind = 'text'
  else if (s.parts.length > 0 && !s.hasFractionSyntax) s.kind = 'text' // pure literal section
  return s
}

const cache = new Map<string, Section[]>()

function compile(code: string): Section[] {
  let sections = cache.get(code)
  if (!sections) {
    sections = splitSections(code).map(compileSection)
    if (cache.size > 2000) cache.clear()
    cache.set(code, sections)
  }
  return sections
}

/** True when the code formats numbers as dates or times. */
export function isDateFormat(code: string | undefined): boolean {
  if (!code) return false
  return compile(code)[0]!.kind === 'date'
}

/** "General": up to 11 significant digits, no trailing zeros, exponent when huge or tiny. */
export function formatGeneral(n: number): string {
  if (!isFinite(n)) return isNaN(n) ? '#NUM!' : n > 0 ? '∞' : '-∞'
  if (n === 0) return '0'
  const abs = Math.abs(n)
  if (abs >= 1e11 || abs < 1e-9) {
    const s = n.toExponential(5).replace(/\.?0+e/, 'e')
    const [m, e] = s.split('e') as [string, string]
    const exp = parseInt(e, 10)
    return `${m}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`
  }
  const s = parseFloat(n.toPrecision(11)).toString()
  if (!s.includes('e')) return s
  return parseFloat(n.toPrecision(11)).toFixed(10).replace(/\.?0+$/, '')
}

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function formatNumberBody(abs: number, s: Section): string {
  if (s.expDigits > 0) {
    if (abs === 0) return (0).toFixed(s.decDigits) + 'E' + (s.expPlus ? '+' : '') + '0'.repeat(s.expDigits)
    let exp = Math.floor(Math.log10(abs))
    let mant = abs / Math.pow(10, exp)
    if (parseFloat(mant.toFixed(s.decDigits)) >= 10) {
      mant /= 10
      exp++
    }
    const sign = exp < 0 ? '-' : s.expPlus ? '+' : ''
    return trimDecimals(toFixedDecimal(mant, s.decDigits), s) + 'E' + sign + String(Math.abs(exp)).padStart(s.expDigits, '0')
  }
  let fixed = trimDecimals(toFixedDecimal(abs, Math.min(s.decDigits, 20)), s)
  let [intPart, decPart] = fixed.split('.') as [string, string | undefined]
  if (intPart === '0' && s.intZeros === 0 && decPart) intPart = ''
  intPart = intPart.padStart(s.intZeros, '0')
  if (s.grouping) intPart = group(intPart)
  fixed = decPart === undefined ? intPart : `${intPart}.${decPart}`
  return fixed
}

/** toFixed that rounds the decimal the user sees (1.005 -> "1.01"), not its binary neighbour. */
function toFixedDecimal(n: number, digits: number): string {
  const p = n.toPrecision(15)
  if (p.includes('e')) return n.toFixed(digits)
  const rounded = Number(Math.round(Number(`${p}e${digits}`)) + `e-${digits}`)
  return (isFinite(rounded) ? rounded : n).toFixed(digits)
}

/** Drop optional (#) trailing decimals. */
function trimDecimals(fixed: string, s: Section): string {
  if (s.decDigits === s.decZeros) return fixed
  const dot = fixed.indexOf('.')
  if (dot < 0) return fixed
  let end = fixed.length
  while (end > dot + 1 + s.decZeros && fixed[end - 1] === '0') end--
  if (end === dot + 1) end = dot
  return fixed.slice(0, end)
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function formatDate(serial: number, s: Section, date1904: boolean): string {
  // Outside 1900-01-00 .. 9999-12-31 there is no date to show; Excel fills the cell with #.
  if (!(serial >= 0 && serial < 2_958_466)) return '#'.repeat(8)
  const p = serialToParts(serial, date1904)
  let out = ''
  for (const part of s.parts) {
    if (part.k === 'lit') out += part.s
    else if (part.k === 'date') {
      const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12
      switch (part.t) {
        case 'y':
        case 'yy':
          out += pad2(p.year % 100)
          break
        case 'm':
          out += p.month
          break
        case 'mm':
          out += pad2(p.month)
          break
        case 'mmm':
          out += MONTHS[p.month - 1]!.slice(0, 3)
          break
        case 'mmmm':
          out += MONTHS[p.month - 1]
          break
        case 'mmmmm':
          out += MONTHS[p.month - 1]![0]
          break
        case 'd':
          out += p.day
          break
        case 'dd':
          out += pad2(p.day)
          break
        case 'ddd':
          out += DAYS[p.weekday]!.slice(0, 3)
          break
        case 'h':
          out += s.hour12 ? h12 : p.hour
          break
        case 'hh':
          out += pad2(s.hour12 ? h12 : p.hour)
          break
        case 'M':
          out += p.minute
          break
        case 'MM':
          out += pad2(p.minute)
          break
        case 's':
          out += p.second
          break
        case 'ss':
          out += pad2(p.second)
          break
        case '[h]':
          out += Math.floor(serial * 24 + 1e-9)
          break
        case '[m]':
          out += Math.floor(serial * 1440 + 1e-9)
          break
        case '[s]':
          out += Math.round(serial * 86400)
          break
        case 'ampm':
          out += p.hour < 12 ? 'AM' : 'PM'
          break
        case 'a/p':
          out += p.hour < 12 ? 'A' : 'P'
          break
        default:
          if (part.t.startsWith('yyy')) out += p.year
          else if (part.t.startsWith('dddd')) out += DAYS[p.weekday]
          else if (part.t.startsWith('hh')) out += pad2(s.hour12 ? h12 : p.hour)
          else if (part.t.startsWith('ss')) out += pad2(p.second)
      }
    }
  }
  return out
}

export interface FormatResult {
  text: string
  /** Colour demanded by the format itself, e.g. [Red] for negatives. */
  color?: string
}

export interface FormatOptions {
  date1904?: boolean
}

/** Render a value the way a cell with number format `code` displays it. */
export function formatValueEx(value: Scalar, code?: string, opts: FormatOptions = {}): FormatResult {
  if (value === null) return { text: '' }
  if (isError(value)) return { text: value.error }
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE' }
  const sections = code ? compile(code) : undefined

  if (typeof value === 'string') {
    const textSection = sections && sections.length >= 4 ? sections[3] : sections?.find((x) => x.parts.some((p) => p.k === 'text'))
    if (!textSection || !textSection.parts.some((p) => p.k === 'text')) return { text: value }
    const text = textSection.parts.map((p) => (p.k === 'lit' ? p.s : p.k === 'text' ? value : '')).join('')
    return textSection.color ? { text, color: textSection.color } : { text }
  }

  if (!sections) return { text: formatGeneral(value) }
  // Pick the section by sign. With one section, negatives keep their minus sign.
  let s = sections[0]!
  let abs = value
  if (sections.length >= 2 && value < 0) {
    s = sections[1]!
    abs = -value
  } else if (sections.length >= 3 && value === 0) {
    s = sections[2]!
  }
  const withColor = (text: string): FormatResult => (s.color ? { text, color: s.color } : { text })

  if (s.kind === 'general') return withColor(formatGeneral(abs))
  if (s.kind === 'date') return withColor(formatDate(value, s, opts.date1904 ?? false))
  if (s.kind === 'text') {
    // A text-only section applied to a number shows its literals.
    return withColor(s.parts.map((p) => (p.k === 'lit' ? p.s : p.k === 'text' ? formatGeneral(value) : '')).join(''))
  }

  const negative = abs < 0
  let n = Math.abs(abs) * Math.pow(100, s.percent) / Math.pow(1000, s.scale)
  // Guard against binary noise such as 1.005 -> 1.00 before fixed rounding.
  n = parseFloat(n.toPrecision(15))
  const body = formatNumberBody(n, s)
  let out = ''
  for (const part of s.parts) out += part.k === 'lit' ? part.s : part.k === 'num' ? body : ''
  const isZero = !/[1-9]/.test(body)
  return withColor(negative && !isZero ? '-' + out : out)
}

export function formatValue(value: Scalar, code?: string, opts?: FormatOptions): string {
  return formatValueEx(value, code, opts).text
}
