import { err, formatValue, isError, jsDateToSerial, partsToSerial, serialToParts, type Scalar } from '@ysheet/core'
import {
  EvalError,
  MAX_SPILL,
  Matrix,
  clean,
  compare,
  parseNumber,
  raise,
  scalar,
  toBool,
  toNumber,
  toText,
  type EvalContext,
  type FnImpl,
  type FnRegistry,
  type LazyFnImpl,
  type Value,
} from './eval'

/**
 * The built-in function library.
 *
 * Aggregates follow Excel's asymmetry: text and booleans inside a referenced
 * range are skipped, but the same values passed directly as arguments are
 * coerced (so SUM("2", TRUE) is 3 while SUM over cells holding them is 0).
 */

// ---------- argument helpers ----------

function eachScalar(v: Value, cb: (s: Scalar, fromRange: boolean) => void): void {
  if (v instanceof Matrix) v.each((s) => cb(s, true))
  else cb(v, false)
}

function numbers(args: Value[]): number[] {
  const out: number[] = []
  for (const a of args) {
    eachScalar(a, (s, fromRange) => {
      if (isError(s)) throw new EvalError(s)
      if (typeof s === 'number') out.push(s)
      else if (!fromRange && s !== null) out.push(toNumber(s))
    })
  }
  return out
}

const num = (v: Value | undefined, dflt?: number): number => {
  if (v === undefined || (v === null && dflt !== undefined)) {
    if (dflt === undefined) raise('#VALUE!', 'Missing argument')
    return dflt
  }
  return toNumber(scalar(v))
}
const text = (v: Value | undefined, dflt = ''): string => (v === undefined ? dflt : toText(scalar(v)))
const bool = (v: Value | undefined, dflt = false): boolean => (v === undefined || v === null ? dflt : toBool(scalar(v)))
const matrix = (v: Value | undefined): Matrix => (v instanceof Matrix ? v : Matrix.of([[v ?? null]]))

function arity(name: string, min: number, max: number, fn: FnImpl): FnImpl {
  return (args, ctx) => {
    if (args.length < min || args.length > max) raise('#VALUE!', `${name} expects ${min === max ? min : `${min}-${max}`} arguments`)
    return fn(args, ctx)
  }
}

/** Compile a SUMIF-style criterion ("&gt;5", "a*", 3) into a predicate. */
function criterion(c: Scalar): (v: Scalar) => boolean {
  if (typeof c !== 'string') return (v) => v !== null && !isError(v) && typeof v === typeof c && compare(v, c) === 0
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(c)!
  const op = m[1] ?? '='
  const rhsText = m[2]!
  const rhsNum = parseNumber(rhsText)
  const rhsBool = /^(true|false)$/i.test(rhsText) ? rhsText.toLowerCase() === 'true' : undefined
  if (op === '=' || op === '<>') {
    const want = op === '='
    let test: (v: Scalar) => boolean
    if (rhsNum !== undefined) test = (v) => (typeof v === 'number' ? v === rhsNum : typeof v === 'string' && parseNumber(v) === rhsNum)
    else if (rhsBool !== undefined) test = (v) => v === rhsBool
    else if (rhsText === '') test = (v) => v === null || v === ''
    else {
      const re = wildcard(rhsText)
      test = (v) => typeof v === 'string' && re.test(v)
    }
    return (v) => !isError(v) && test(v) === want
  }
  const cmp = (d: number) => (op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0)
  if (rhsNum !== undefined) return (v) => typeof v === 'number' && cmp(v - rhsNum)
  return (v) => typeof v === 'string' && cmp(compare(v, rhsText))
}

function wildcard(pattern: string): RegExp {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '~' && i + 1 < pattern.length) re += escapeRe(pattern[++i]!)
    else if (ch === '*') re += '.*'
    else if (ch === '?') re += '.'
    else re += escapeRe(ch)
  }
  return new RegExp(`^${re}$`, 'is')
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Rows (as flat indexes) of `ranges[0]` satisfying every range/criterion pair. */
function matchingIndexes(pairs: Value[]): { rows: number; cols: number; hit: (r: number, c: number) => boolean } {
  const first = matrix(pairs[0])
  const tests = [] as { m: Matrix; p: (v: Scalar) => boolean }[]
  for (let i = 0; i + 1 < pairs.length; i += 2) tests.push({ m: matrix(pairs[i]), p: criterion(scalar(pairs[i + 1]!)) })
  return { rows: first.rows, cols: first.cols, hit: (r, c) => tests.every((t) => t.p(t.m.get(r, c))) }
}

function conditional(values: Matrix, pairs: Value[]): number[] {
  const { rows, cols, hit } = matchingIndexes(pairs)
  const out: number[] = []
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      if (!hit(r, c)) continue
      const v = values.get(r, c)
      if (isError(v)) throw new EvalError(v)
      if (typeof v === 'number') out.push(v)
    }
  return out
}

const sum = (xs: number[]) => {
  // Kahan summation keeps long columns of decimals from drifting.
  let s = 0
  let comp = 0
  for (const x of xs) {
    const y = x - comp
    const t = s + y
    comp = t - s - y
    s = t
  }
  return clean(s)
}

function variance(xs: number[], sample: boolean): number {
  const n = xs.length
  if (n < (sample ? 2 : 1)) raise('#DIV/0!')
  const mean = sum(xs) / n
  return xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (sample ? n - 1 : n)
}

function roundTo(x: number, digits: number, mode: 'half' | 'up' | 'down'): number {
  const f = Math.pow(10, Math.trunc(digits))
  const scaled = parseFloat((Math.abs(x) * f).toPrecision(15))
  const r = mode === 'half' ? Math.round(scaled) : mode === 'up' ? Math.ceil(scaled) : Math.floor(scaled)
  return clean((Math.sign(x) * r) / f)
}

/** Position of `needle` in a one-dimensional lookup vector, or -1. */
function lookupIndex(needle: Scalar, vec: Scalar[], mode: number): number {
  if (isError(needle)) throw new EvalError(needle)
  if (mode === 0) {
    const pred = typeof needle === 'string' && /[*?]/.test(needle) ? wildcard(needle) : null
    return vec.findIndex((v) =>
      pred ? typeof v === 'string' && pred.test(v) : v !== null && !isError(v) && typeof v === typeof needle && compare(v, needle) === 0,
    )
  }
  // Approximate match: last element <= needle (mode 1) or >= needle (mode -1), same type only.
  let best = -1
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i]!
    if (v === null || isError(v) || typeof v !== typeof needle) continue
    const d = compare(v, needle)
    if (mode > 0 ? d <= 0 : d >= 0) best = i
    else if (mode > 0) break
  }
  return best
}

function vector(m: Matrix): Scalar[] {
  const out: Scalar[] = []
  if (m.cols === 1) for (let r = 0; r < m.rows; r++) out.push(m.get(r, 0))
  else for (let c = 0; c < m.cols; c++) out.push(m.get(0, c))
  return out
}

/** Serial of 31 Dec 9999, the last date Excel represents. */
const MAX_DATE_SERIAL = 2_958_465

function dateSerial(v: Value | undefined): number {
  const n = num(v)
  if (n < 0 || n >= MAX_DATE_SERIAL + 1) raise('#NUM!')
  return n
}

const typeIs = (pred: (s: Scalar) => boolean): FnImpl => (args) => pred(scalar(args[0] ?? null))

// ---------- registry ----------

export function createFunctions(): FnRegistry {
  const reg: FnRegistry = new Map()
  const def = (name: string, min: number, max: number, fn: FnImpl) => reg.set(name, { fn: arity(name, min, max, fn) })
  const lazy = (name: string, fn: LazyFnImpl) => reg.set(name, { lazy: fn })
  const volatile = (name: string, fn: FnImpl) => reg.set(name, { fn, volatile: true })
  const INF = Infinity

  // --- math & statistics
  def('SUM', 1, INF, (a) => sum(numbers(a)))
  def('PRODUCT', 1, INF, (a) => clean(numbers(a).reduce((p, x) => p * x, 1)))
  def('AVERAGE', 1, INF, (a) => {
    const xs = numbers(a)
    if (xs.length === 0) raise('#DIV/0!')
    return clean(sum(xs) / xs.length)
  })
  def('MIN', 1, INF, (a) => {
    const xs = numbers(a)
    return xs.length ? xs.reduce((m, x) => (x < m ? x : m)) : 0
  })
  def('MAX', 1, INF, (a) => {
    const xs = numbers(a)
    return xs.length ? xs.reduce((m, x) => (x > m ? x : m)) : 0
  })
  def('COUNT', 1, INF, (a) => {
    let n = 0
    for (const v of a) eachScalar(v, (s, fromRange) => (typeof s === 'number' || (!fromRange && typeof s === 'string' && parseNumber(s) !== undefined) ? n++ : 0))
    return n
  })
  def('COUNTA', 1, INF, (a) => {
    let n = 0
    for (const v of a) eachScalar(v, (s) => (s !== null ? n++ : 0))
    return n
  })
  def('COUNTBLANK', 1, 1, (a) => {
    const m = matrix(a[0])
    let filled = 0
    m.each((s) => (s !== '' ? filled++ : 0))
    return m.rows * m.cols - filled
  })
  def('MEDIAN', 1, INF, (a) => {
    const xs = numbers(a).sort((x, y) => x - y)
    if (!xs.length) raise('#NUM!')
    const mid = xs.length >> 1
    return xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2
  })
  def('STDEV', 1, INF, (a) => Math.sqrt(variance(numbers(a), true)))
  def('STDEVP', 1, INF, (a) => Math.sqrt(variance(numbers(a), false)))
  def('VAR', 1, INF, (a) => variance(numbers(a), true))
  def('VARP', 1, INF, (a) => variance(numbers(a), false))
  for (const [alias, target] of [['STDEV.S', 'STDEV'], ['STDEV.P', 'STDEVP'], ['VAR.S', 'VAR'], ['VAR.P', 'VARP']] as const) reg.set(alias, reg.get(target)!)
  def('LARGE', 2, 2, (a) => {
    const xs = numbers([a[0]!]).sort((x, y) => y - x)
    const k = num(a[1])
    return xs[k - 1] ?? raise('#NUM!')
  })
  def('SMALL', 2, 2, (a) => {
    const xs = numbers([a[0]!]).sort((x, y) => x - y)
    const k = num(a[1])
    return xs[k - 1] ?? raise('#NUM!')
  })
  def('SUMPRODUCT', 1, INF, (a) => {
    const ms = a.map(matrix)
    const { rows, cols } = ms[0]!
    if (ms.some((m) => m.rows !== rows || m.cols !== cols)) raise('#VALUE!', 'Arrays differ in size')
    let total = 0
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let p = 1
        for (const m of ms) {
          const v = m.get(r, c)
          if (isError(v)) throw new EvalError(v)
          p *= typeof v === 'number' ? v : typeof v === 'boolean' && ms.length === 1 ? +v : 0
        }
        total += p
      }
    return clean(total)
  })
  def('ABS', 1, 1, (a) => Math.abs(num(a[0])))
  def('SIGN', 1, 1, (a) => Math.sign(num(a[0])))
  def('SQRT', 1, 1, (a) => (num(a[0]) < 0 ? raise('#NUM!') : Math.sqrt(num(a[0]))))
  def('POWER', 2, 2, (a) => clean(Math.pow(num(a[0]), num(a[1]))))
  def('EXP', 1, 1, (a) => clean(Math.exp(num(a[0]))))
  def('LN', 1, 1, (a) => (num(a[0]) <= 0 ? raise('#NUM!') : Math.log(num(a[0]))))
  def('LOG10', 1, 1, (a) => (num(a[0]) <= 0 ? raise('#NUM!') : clean(Math.log10(num(a[0])))))
  def('LOG', 1, 2, (a) => (num(a[0]) <= 0 ? raise('#NUM!') : clean(Math.log(num(a[0])) / Math.log(num(a[1], 10)))))
  def('PI', 0, 0, () => Math.PI)
  def('INT', 1, 1, (a) => Math.floor(num(a[0])))
  def('TRUNC', 1, 2, (a) => roundTo(num(a[0]), num(a[1], 0), 'down'))
  def('ROUND', 2, 2, (a) => roundTo(num(a[0]), num(a[1]), 'half'))
  def('ROUNDUP', 2, 2, (a) => roundTo(num(a[0]), num(a[1]), 'up'))
  def('ROUNDDOWN', 2, 2, (a) => roundTo(num(a[0]), num(a[1]), 'down'))
  def('MOD', 2, 2, (a) => {
    const d = num(a[1])
    if (d === 0) raise('#DIV/0!')
    const n = num(a[0])
    return clean(n - d * Math.floor(n / d))
  })
  def('FLOOR', 1, 2, (a) => {
    const s = num(a[1], 1)
    return s === 0 ? 0 : clean(Math.floor(parseFloat((num(a[0]) / s).toPrecision(15))) * s)
  })
  def('CEILING', 1, 2, (a) => {
    const s = num(a[1], 1)
    return s === 0 ? 0 : clean(Math.ceil(parseFloat((num(a[0]) / s).toPrecision(15))) * s)
  })
  volatile('RAND', () => Math.random())
  volatile('RANDBETWEEN', (a) => {
    const lo = Math.ceil(num(a[0]))
    const hi = Math.floor(num(a[1]))
    if (lo > hi) raise('#NUM!')
    return lo + Math.floor(Math.random() * (hi - lo + 1))
  })

  // --- conditional aggregates
  def('SUMIF', 2, 3, (a) => sum(conditional(matrix(a[2] ?? a[0]), [a[0]!, a[1]!])))
  def('COUNTIF', 2, 2, (a) => {
    const { rows, cols, hit } = matchingIndexes(a)
    let n = 0
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (hit(r, c)) n++
    return n
  })
  def('AVERAGEIF', 2, 3, (a) => {
    const xs = conditional(matrix(a[2] ?? a[0]), [a[0]!, a[1]!])
    return xs.length ? clean(sum(xs) / xs.length) : raise('#DIV/0!')
  })
  def('SUMIFS', 3, INF, (a) => sum(conditional(matrix(a[0]), a.slice(1))))
  def('COUNTIFS', 2, INF, (a) => {
    const { rows, cols, hit } = matchingIndexes(a)
    let n = 0
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (hit(r, c)) n++
    return n
  })
  def('AVERAGEIFS', 3, INF, (a) => {
    const xs = conditional(matrix(a[0]), a.slice(1))
    return xs.length ? clean(sum(xs) / xs.length) : raise('#DIV/0!')
  })
  // No match yields 0, as in Excel. reduce, not Math.max(...xs): spreading a long column overflows the stack.
  def('MAXIFS', 3, INF, (a) => {
    const xs = conditional(matrix(a[0]), a.slice(1))
    return xs.length ? xs.reduce((m, x) => (x > m ? x : m)) : 0
  })
  def('MINIFS', 3, INF, (a) => {
    const xs = conditional(matrix(a[0]), a.slice(1))
    return xs.length ? xs.reduce((m, x) => (x < m ? x : m)) : 0
  })

  // --- logical (lazy: untaken branches are never evaluated)
  lazy('IF', (a, ctx, ev) => (toBool(scalar(ev(a[0] ?? null), ctx)) ? (a.length > 1 ? ev(a[1] ?? null) : true) : a.length > 2 ? ev(a[2] ?? null) : false))
  lazy('IFS', (a, ctx, ev) => {
    for (let i = 0; i + 1 < a.length; i += 2) if (toBool(scalar(ev(a[i] ?? null), ctx))) return ev(a[i + 1] ?? null)
    return raise('#N/A')
  })
  const catching = (codes: ((c: string) => boolean)): LazyFnImpl => (a, ctx, ev) => {
    try {
      const v = scalar(ev(a[0] ?? null), ctx)
      if (isError(v) && codes(v.error)) return ev(a[1] ?? null)
      return v
    } catch (e) {
      if (e instanceof EvalError && codes(e.value.error)) return ev(a[1] ?? null)
      throw e
    }
  }
  lazy('IFERROR', catching(() => true))
  lazy('IFNA', catching((c) => c === '#N/A'))
  lazy('SWITCH', (a, ctx, ev) => {
    const subject = scalar(ev(a[0] ?? null), ctx)
    let i = 1
    for (; i + 1 < a.length; i += 2) if (compare(subject, scalar(ev(a[i] ?? null), ctx)) === 0) return ev(a[i + 1] ?? null)
    return i < a.length ? ev(a[i] ?? null) : raise('#N/A')
  })
  lazy('CHOOSE', (a, ctx, ev) => {
    const i = Math.trunc(toNumber(scalar(ev(a[0] ?? null), ctx)))
    if (i < 1 || i >= a.length) raise('#VALUE!')
    return ev(a[i] ?? null)
  })
  const logical = (name: string, combine: (bs: boolean[]) => boolean) =>
    def(name, 1, INF, (a) => {
      const bs: boolean[] = []
      for (const v of a) eachScalar(v, (s, fromRange) => {
        if (isError(s)) throw new EvalError(s)
        if (fromRange ? typeof s === 'boolean' || typeof s === 'number' : s !== null) bs.push(toBool(s))
      })
      if (!bs.length) raise('#VALUE!')
      return combine(bs)
    })
  logical('AND', (bs) => bs.every(Boolean))
  logical('OR', (bs) => bs.some(Boolean))
  logical('XOR', (bs) => bs.filter(Boolean).length % 2 === 1)
  def('NOT', 1, 1, (a) => !bool(a[0]))
  def('TRUE', 0, 0, () => true)
  def('FALSE', 0, 0, () => false)

  // --- text
  const concat: FnImpl = (a) => {
    let s = ''
    for (const v of a) eachScalar(v, (x) => (s += toText(x)))
    return s
  }
  def('CONCAT', 1, INF, concat)
  def('CONCATENATE', 1, INF, concat)
  def('TEXTJOIN', 3, INF, (a) => {
    const sep = text(a[0])
    const skipEmpty = bool(a[1])
    const parts: string[] = []
    for (const v of a.slice(2)) {
      if (v instanceof Matrix) for (const row of v.toArray()) for (const x of row) parts.push(toText(x))
      else parts.push(toText(v))
    }
    return (skipEmpty ? parts.filter((p) => p !== '') : parts).join(sep)
  })
  def('LEN', 1, 1, (a) => text(a[0]).length)
  def('UPPER', 1, 1, (a) => text(a[0]).toUpperCase())
  def('LOWER', 1, 1, (a) => text(a[0]).toLowerCase())
  def('PROPER', 1, 1, (a) => text(a[0]).toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_, p, c) => p + c.toUpperCase()))
  def('TRIM', 1, 1, (a) => text(a[0]).replace(/ +/g, ' ').replace(/^ | $/g, ''))
  def('LEFT', 1, 2, (a) => text(a[0]).slice(0, Math.max(0, Math.trunc(num(a[1], 1)))))
  def('RIGHT', 1, 2, (a) => {
    const n = Math.max(0, Math.trunc(num(a[1], 1)))
    return n === 0 ? '' : text(a[0]).slice(-n)
  })
  def('MID', 3, 3, (a) => {
    const start = num(a[1])
    const len = num(a[2])
    if (start < 1 || len < 0) raise('#VALUE!')
    return text(a[0]).substr(start - 1, len)
  })
  def('REPT', 2, 2, (a) => text(a[0]).repeat(Math.max(0, Math.min(32767, num(a[1])))))
  def('EXACT', 2, 2, (a) => text(a[0]) === text(a[1]))
  def('SUBSTITUTE', 3, 4, (a) => {
    const s = text(a[0])
    const from = text(a[1])
    const to = text(a[2])
    if (from === '') return s
    if (a[3] === undefined) return s.split(from).join(to)
    const nth = num(a[3])
    let idx = -1
    for (let i = 0; i < nth; i++) {
      idx = s.indexOf(from, idx + 1)
      if (idx < 0) return s
    }
    return s.slice(0, idx) + to + s.slice(idx + from.length)
  })
  def('REPLACE', 4, 4, (a) => {
    const s = text(a[0])
    const start = num(a[1]) - 1
    return s.slice(0, start) + text(a[3]) + s.slice(start + num(a[2]))
  })
  def('FIND', 2, 3, (a) => {
    const i = text(a[1]).indexOf(text(a[0]), num(a[2], 1) - 1)
    return i < 0 ? raise('#VALUE!') : i + 1
  })
  def('SEARCH', 2, 3, (a) => {
    const start = num(a[2], 1) - 1
    const m = new RegExp(wildcard(text(a[0])).source.slice(1, -1), 'is').exec(text(a[1]).slice(start))
    return m ? m.index + start + 1 : raise('#VALUE!')
  })
  def('VALUE', 1, 1, (a) => num(a[0]))
  def('TEXT', 2, 2, (a, ctx) => formatValue(scalar(a[0]!), text(a[1]), { date1904: ctx.date1904 }))
  def('T', 1, 1, (a) => (typeof scalar(a[0]!) === 'string' ? scalar(a[0]!) : ''))
  def('N', 1, 1, (a) => {
    const v = scalar(a[0]!)
    return typeof v === 'number' ? v : v === true ? 1 : isError(v) ? v : 0
  })

  // --- lookup & reference
  // ROW and COLUMN ask where a reference is, not what it holds, so they look at the argument unevaluated.
  const position = (axis: 'row' | 'col'): LazyFnImpl => (a, ctx, ev) => {
    if (a.length > 1) raise('#VALUE!')
    const node = a[0]
    if (!node) return ctx[axis] + 1
    if (node.t === 'ref') return Math.min(node.a[axis] ?? 0, node.b ? (node.b[axis] ?? 0) : Infinity) + 1
    const v = ev(node)
    return (v instanceof Matrix && v.origin ? v.origin[axis] : ctx[axis]) + 1
  }
  lazy('ROW', position('row'))
  lazy('COLUMN', position('col'))
  def('ROWS', 1, 1, (a) => matrix(a[0]).rows)
  def('COLUMNS', 1, 1, (a) => matrix(a[0]).cols)
  // --- arrays: these return more than one value, which the engine lays out from the formula's cell
  def('ARRAYFORMULA', 1, 1, (a) => (a[0] instanceof Matrix ? Matrix.of(a[0].toArray()) : a[0]!))
  def('SEQUENCE', 1, 4, (a) => {
    const rows = Math.trunc(num(a[0]))
    const cols = Math.trunc(num(a[1], 1))
    const start = num(a[2], 1)
    const step = num(a[3], 1)
    if (rows < 1 || cols < 1 || rows * cols > MAX_SPILL) raise('#NUM!')
    const out: Scalar[][] = []
    for (let r = 0; r < rows; r++) {
      const line: Scalar[] = []
      for (let c = 0; c < cols; c++) line.push(clean(start + (r * cols + c) * step))
      out.push(line)
    }
    return Matrix.of(out)
  })
  def('TRANSPOSE', 1, 1, (a) => {
    const m = matrix(a[0])
    const data = m.toArray()
    return Matrix.of(Array.from({ length: m.cols }, (_, c) => data.map((row) => row[c] ?? null)))
  })
  def('FILTER', 2, 3, (a) => {
    const m = matrix(a[0])
    const include = matrix(a[1])
    const keep = (v: Scalar): boolean => {
      if (isError(v)) throw new EvalError(v)
      if (v === null) return false
      if (typeof v === 'string') return raise('#VALUE!')
      return typeof v === 'boolean' ? v : v !== 0
    }
    const data = m.toArray()
    let out: Scalar[][] = []
    // The include vector says which rows to keep, or (when it lies along the top) which columns.
    if (include.cols === 1 && include.rows === m.rows) out = data.filter((_, r) => keep(include.get(r, 0)))
    else if (include.rows === 1 && include.cols === m.cols) {
      const cols: number[] = []
      for (let c = 0; c < m.cols; c++) if (keep(include.get(0, c))) cols.push(c)
      if (cols.length > 0) out = data.map((row) => cols.map((c) => row[c] ?? null))
    } else raise('#VALUE!')
    if (out.length === 0) return a[2] !== undefined ? a[2] : raise('#N/A')
    return Matrix.of(out)
  })
  def('SORT', 1, 4, (a) => {
    const m = matrix(a[0])
    const data = m.toArray()
    const col = Math.trunc(num(a[1], 1))
    if (col < 1 || col > m.cols) raise('#VALUE!')
    // 1 or TRUE sorts ascending; -1, 0 or FALSE descending.
    const ascending = num(a[2], 1) > 0
    const rank = (v: Scalar) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : typeof v === 'boolean' ? 2 : 3)
    const order = data.map((_, i) => i)
    order.sort((x, y) => {
      const p = data[x]![col - 1] ?? null
      const q = data[y]![col - 1] ?? null
      // Blanks go last whichever way the rest is sorted.
      if (p === null || q === null) return p === q ? x - y : p === null ? 1 : -1
      const rp = rank(p)
      let d = rp - rank(q)
      if (d === 0 && rp !== 3) d = compare(p, q)
      return (ascending ? d : -d) || x - y
    })
    return Matrix.of(order.map((i) => data[i]!))
  })
  const uniqueKey = (v: Scalar): string => (v === null ? 'e' : typeof v === 'number' ? `n${v}` : typeof v === 'string' ? `s${v.toLowerCase()}` : typeof v === 'boolean' ? `b${v}` : `x${v.error}`)
  def('UNIQUE', 1, 3, (a) => {
    const seen = new Set<string>()
    const out: Scalar[][] = []
    for (const row of matrix(a[0]).toArray()) {
      const k = row.map(uniqueKey).join('\u0001')
      if (seen.has(k)) continue
      seen.add(k)
      out.push(row)
    }
    return Matrix.of(out)
  })
  def('COUNTUNIQUE', 1, INF, (a) => {
    const seen = new Set<string>()
    for (const v of a)
      eachScalar(v, (x) => {
        if (isError(x)) throw new EvalError(x)
        if (x !== null) seen.add(uniqueKey(x))
      })
    return seen.size
  })
  def('INDEX', 2, 3, (a) => {
    const m = matrix(a[0])
    let r = num(a[1], 0)
    let c = num(a[2], 0)
    // A single row or column may be indexed with one number.
    if (a[2] === undefined && m.rows === 1) [r, c] = [1, r]
    if (r === 0 && m.rows === 1) r = 1
    if (c === 0 && m.cols === 1) c = 1
    if (r < 0 || c < 0 || r > m.rows || c > m.cols) raise('#REF!')
    if (r === 0) return Matrix.of(m.toArray().map((row) => [row[c - 1] ?? null]))
    if (c === 0) return Matrix.of([m.toArray()[r - 1]!])
    return m.get(r - 1, c - 1)
  })
  def('MATCH', 2, 3, (a) => {
    const i = lookupIndex(scalar(a[0]!), vector(matrix(a[1])), num(a[2], 1))
    return i < 0 ? raise('#N/A') : i + 1
  })
  const tableLookup = (vertical: boolean): FnImpl => (a) => {
    const m = matrix(a[1])
    const index = num(a[2])
    const approx = bool(a[3], true)
    if (index < 1 || index > (vertical ? m.cols : m.rows)) raise('#REF!')
    const keys: Scalar[] = []
    for (let i = 0; i < (vertical ? m.rows : m.cols); i++) keys.push(vertical ? m.get(i, 0) : m.get(0, i))
    const i = lookupIndex(scalar(a[0]!), keys, approx ? 1 : 0)
    if (i < 0) raise('#N/A')
    return vertical ? m.get(i, index - 1) : m.get(index - 1, i)
  }
  def('VLOOKUP', 3, 4, tableLookup(true))
  def('HLOOKUP', 3, 4, tableLookup(false))
  def('XLOOKUP', 3, 6, (a) => {
    const keys = vector(matrix(a[1]))
    const results = matrix(a[2])
    const mode = num(a[4], 0)
    // XLOOKUP's match_mode: 0 exact, -1 exact or next smaller, 1 exact or next larger, 2 wildcard.
    let i = lookupIndex(scalar(a[0]!), keys, 0)
    if (i < 0 && (mode === -1 || mode === 1)) {
      const needle = scalar(a[0]!)
      let best: Scalar = null
      keys.forEach((k, idx) => {
        if (k === null || isError(k) || typeof k !== typeof needle) return
        const d = compare(k, needle)
        if ((mode === -1 ? d < 0 : d > 0) && (best === null || (mode === -1 ? compare(k, best) > 0 : compare(k, best) < 0))) {
          best = k
          i = idx
        }
      })
    }
    if (i < 0) return a[3] !== undefined && a[3] !== null ? a[3] : raise('#N/A')
    return results.cols === 1 || results.rows > 1 ? results.get(i, 0) : results.get(0, i)
  })

  // --- date & time
  volatile('NOW', (_a, ctx) => jsDateToSerial(new Date(), ctx.date1904))
  volatile('TODAY', (_a, ctx) => Math.floor(jsDateToSerial(new Date(), ctx.date1904)))
  def('DATE', 3, 3, (a, ctx) => {
    let y = Math.trunc(num(a[0]))
    if (y < 1900) y += 1900
    return partsToSerial(y, Math.trunc(num(a[1])), Math.trunc(num(a[2])), 0, 0, 0, ctx.date1904)
  })
  def('TIME', 3, 3, (a) => ((num(a[0]) * 3600 + num(a[1]) * 60 + num(a[2])) / 86400) % 1)
  const part = (name: string, pick: (p: ReturnType<typeof serialToParts>) => number) =>
    def(name, 1, 1, (a, ctx) => pick(serialToParts(dateSerial(a[0]), ctx.date1904)))
  part('YEAR', (p) => p.year)
  part('MONTH', (p) => p.month)
  part('DAY', (p) => p.day)
  part('HOUR', (p) => p.hour)
  part('MINUTE', (p) => p.minute)
  part('SECOND', (p) => p.second)
  def('WEEKDAY', 1, 2, (a, ctx) => {
    const wd = serialToParts(dateSerial(a[0]), ctx.date1904).weekday // 0 = Sunday
    const type = num(a[1], 1)
    return type === 2 ? ((wd + 6) % 7) + 1 : type === 3 ? (wd + 6) % 7 : wd + 1
  })
  def('DAYS', 2, 2, (a) => Math.floor(num(a[0])) - Math.floor(num(a[1])))
  const addMonths = (serial: number, months: number, endOfMonth: boolean, ctx: EvalContext) => {
    const p = serialToParts(serial, ctx.date1904)
    const target = new Date(Date.UTC(p.year, p.month - 1 + months + (endOfMonth ? 1 : 0), endOfMonth ? 0 : 1))
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
    return partsToSerial(target.getUTCFullYear(), target.getUTCMonth() + 1, endOfMonth ? lastDay : Math.min(p.day, lastDay), 0, 0, 0, ctx.date1904)
  }
  def('EDATE', 2, 2, (a, ctx) => addMonths(dateSerial(a[0]), Math.trunc(num(a[1])), false, ctx))
  def('EOMONTH', 2, 2, (a, ctx) => addMonths(dateSerial(a[0]), Math.trunc(num(a[1])), true, ctx))
  def('DATEDIF', 3, 3, (a, ctx) => {
    const s = Math.floor(dateSerial(a[0]))
    const e = Math.floor(dateSerial(a[1]))
    if (s > e) raise('#NUM!')
    const p = serialToParts(s, ctx.date1904)
    const q = serialToParts(e, ctx.date1904)
    const months = (q.year - p.year) * 12 + (q.month - p.month) - (q.day < p.day ? 1 : 0)
    switch (text(a[2]).toUpperCase()) {
      case 'D':
        return e - s
      case 'M':
        return months
      case 'Y':
        return Math.floor(months / 12)
      case 'YM':
        return months % 12
      default:
        return raise('#NUM!', 'Unsupported DATEDIF unit')
    }
  })

  // --- information
  reg.set('ISBLANK', { fn: typeIs((s) => s === null) })
  reg.set('ISNUMBER', { fn: typeIs((s) => typeof s === 'number') })
  reg.set('ISTEXT', { fn: typeIs((s) => typeof s === 'string') })
  reg.set('ISNONTEXT', { fn: typeIs((s) => typeof s !== 'string') })
  reg.set('ISLOGICAL', { fn: typeIs((s) => typeof s === 'boolean') })
  // The IS* error tests must see the error instead of propagating it, so they evaluate lazily.
  const errorTest = (pred: (code: string) => boolean): LazyFnImpl => (a, ctx, ev) => {
    try {
      const v = scalar(ev(a[0] ?? null), ctx)
      return isError(v) && pred(v.error)
    } catch (e) {
      if (e instanceof EvalError) return pred(e.value.error)
      throw e
    }
  }
  lazy('ISERROR', errorTest(() => true))
  lazy('ISERR', errorTest((c) => c !== '#N/A'))
  lazy('ISNA', errorTest((c) => c === '#N/A'))
  def('NA', 0, 0, () => err('#N/A'))

  return reg
}
