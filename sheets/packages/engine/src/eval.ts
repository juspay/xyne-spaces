import { MAX_COLS, MAX_ROWS, err, formatGeneral, isError, type CellError, type ErrorCode, type Scalar } from '@xyne-sheets/core'
import type { BinaryOp, Node } from './parser'

/** Thrown to unwind evaluation with a spreadsheet error; caught per cell and by IFERROR. */
export class EvalError extends Error {
  constructor(readonly value: CellError) {
    super(value.error)
  }
}

export function raise(code: ErrorCode, message?: string): never {
  throw new EvalError(err(code, message))
}

/**
 * A rectangle of values: either a view onto a sheet (lazy, possibly a whole
 * column) or a computed array. `each` visits only non-empty cells, so
 * aggregating A:A costs the number of filled cells, not a million.
 */
export class Matrix {
  constructor(
    readonly rows: number,
    readonly cols: number,
    readonly get: (r: number, c: number) => Scalar,
    readonly each: (cb: (v: Scalar, r: number, c: number) => void) => void,
    /** Set when the matrix is a sheet range: its absolute top-left corner. */
    readonly origin?: { row: number; col: number },
    /** Set when the matrix is a sheet range: whether a row of it is hidden (bit 0 by hand, bit 1 by a filter). */
    readonly rowState?: (r: number) => number,
  ) {}

  static of(data: Scalar[][]): Matrix {
    const rows = data.length
    const cols = data[0]?.length ?? 0
    return new Matrix(
      rows,
      cols,
      (r, c) => data[r]?.[c] ?? null,
      (cb) => {
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cb(data[r]![c] ?? null, r, c)
      },
    )
  }

  toArray(): Scalar[][] {
    const out: Scalar[][] = []
    for (let r = 0; r < this.rows; r++) {
      const row: Scalar[] = []
      for (let c = 0; c < this.cols; c++) row.push(this.get(r, c))
      out.push(row)
    }
    return out
  }
}

export type Value = Scalar | Matrix

/** What the evaluator needs from a sheet. */
export interface SheetView {
  readonly maxRow: number
  readonly maxCol: number
  readonly size: number
  valueAt(row: number, col: number): Scalar
  forEachCell(cb: (row: number, col: number, value: Scalar) => void): void
  /** 0 when the row is shown; bit 0 set when hidden by hand, bit 1 when filtered out. */
  rowState(row: number): number
}

export interface EvalContext {
  /** Lower-cased name of the sheet the formula lives in. */
  sheet: string
  row: number
  col: number
  date1904: boolean
  getSheet(nameLower: string): SheetView | undefined
  getName(nameLower: string, sheet: string): Node | undefined
  /** Guards against names that refer to themselves. */
  nameDepth: number
}

export type FnImpl = (args: Value[], ctx: EvalContext) => Value
export type LazyFnImpl = (args: (Node | null)[], ctx: EvalContext, ev: (n: Node | null) => Value) => Value
export interface FnSpec {
  fn?: FnImpl
  lazy?: LazyFnImpl
  volatile?: boolean
  /** The result depends on which rows are hidden, so it is recalculated when that changes. */
  visibility?: boolean
}
export type FnRegistry = Map<string, FnSpec>

// ---------- coercion ----------

/** Collapse a matrix to one value: implicit intersection for ranges, top-left otherwise. */
export function scalar(v: Value, ctx?: EvalContext): Scalar {
  if (!(v instanceof Matrix)) return v
  if (v.rows === 1 && v.cols === 1) return v.get(0, 0)
  if (ctx && v.origin) {
    if (v.cols === 1 && ctx.row >= v.origin.row && ctx.row < v.origin.row + v.rows) return v.get(ctx.row - v.origin.row, 0)
    if (v.rows === 1 && ctx.col >= v.origin.col && ctx.col < v.origin.col + v.cols) return v.get(0, ctx.col - v.origin.col)
  }
  return v.get(0, 0)
}

export function parseNumber(s: string): number | undefined {
  const t = s.trim()
  if (t === '') return undefined
  const m = /^([+-]?)\$?((?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?(?:[eE][+-]?\d+)?)(%?)$/.exec(t)
  if (!m || !/\d/.test(m[2]!)) return undefined
  const n = parseFloat(m[1]! + m[2]!.replace(/,/g, ''))
  return isFinite(n) ? (m[3] ? n / 100 : n) : undefined
}

export function toNumber(v: Scalar): number {
  if (typeof v === 'number') return v
  if (v === null) return 0
  if (typeof v === 'boolean') return v ? 1 : 0
  if (isError(v)) throw new EvalError(v)
  const n = parseNumber(v)
  if (n === undefined) raise('#VALUE!', `"${v}" is not a number`)
  return n
}

export function toText(v: Scalar): string {
  if (typeof v === 'string') return v
  if (v === null) return ''
  if (typeof v === 'number') return formatGeneral(v)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  throw new EvalError(v)
}

export function toBool(v: Scalar): boolean {
  if (typeof v === 'boolean') return v
  if (v === null) return false
  if (typeof v === 'number') return v !== 0
  if (isError(v)) throw new EvalError(v)
  const u = v.toUpperCase()
  if (u === 'TRUE') return true
  if (u === 'FALSE') return false
  return raise('#VALUE!', `"${v}" is not a boolean`)
}

/** Excel's total order: numbers < text < booleans; text compares case-insensitively. */
export function compare(a: Scalar, b: Scalar): number {
  if (isError(a)) throw new EvalError(a)
  if (isError(b)) throw new EvalError(b)
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0
  const rank = (x: Scalar) => (typeof x === 'number' ? 0 : typeof x === 'string' ? 1 : 2)
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  if (typeof a === 'string') {
    const x = a.toLowerCase()
    const y = (b as string).toLowerCase()
    return x < y ? -1 : x > y ? 1 : 0
  }
  return Number(a) - Number(b)
}

// ---------- operators ----------

function binaryScalar(op: BinaryOp, a: Scalar, b: Scalar): Scalar {
  switch (op) {
    case '+':
      return clean(toNumber(a) + toNumber(b))
    case '-':
      return clean(toNumber(a) - toNumber(b))
    case '*':
      return clean(toNumber(a) * toNumber(b))
    case '/': {
      const x = toNumber(a)
      const d = toNumber(b)
      if (d === 0) raise('#DIV/0!')
      return clean(x / d)
    }
    case '^': {
      const x = toNumber(a)
      const y = toNumber(b)
      if (x === 0 && y < 0) raise('#DIV/0!')
      return clean(Math.pow(x, y))
    }
    case '&':
      return toText(a) + toText(b)
    case '=':
      return compare(a, b) === 0
    case '<>':
      return compare(a, b) !== 0
    case '<':
      return compare(a, b) < 0
    case '>':
      return compare(a, b) > 0
    case '<=':
      return compare(a, b) <= 0
    case '>=':
      return compare(a, b) >= 0
  }
}

/** Non-finite results are errors, and sums like 0.1+0.2 are snapped to 15 significant digits as Excel does. */
export function clean(n: number): number {
  if (!isFinite(n)) raise('#NUM!')
  return n === 0 || Number.isInteger(n) ? n : parseFloat(n.toPrecision(15))
}

/** Apply a scalar operation element-wise when either side is an array. */
function lift(a: Value, b: Value, f: (x: Scalar, y: Scalar) => Scalar): Value {
  const am = a instanceof Matrix && (a.rows > 1 || a.cols > 1) ? a : null
  const bm = b instanceof Matrix && (b.rows > 1 || b.cols > 1) ? b : null
  if (!am && !bm) return f(scalar(a), scalar(b))
  const rows = Math.max(am?.rows ?? 1, bm?.rows ?? 1)
  const cols = Math.max(am?.cols ?? 1, bm?.cols ?? 1)
  if (rows * cols > 2_000_000) raise('#NUM!', 'Array too large')
  const pick = (m: Matrix | null, v: Value, r: number, c: number): Scalar => {
    if (!m) return scalar(v)
    if ((m.rows > 1 && r >= m.rows) || (m.cols > 1 && c >= m.cols)) return err('#N/A')
    return m.get(m.rows === 1 ? 0 : r, m.cols === 1 ? 0 : c)
  }
  const out: Scalar[][] = []
  for (let r = 0; r < rows; r++) {
    const row: Scalar[] = []
    for (let c = 0; c < cols; c++) {
      try {
        row.push(f(pick(am, a, r, c), pick(bm, b, r, c)))
      } catch (e) {
        if (e instanceof EvalError) row.push(e.value)
        else throw e
      }
    }
    out.push(row)
  }
  return Matrix.of(out)
}

// ---------- references ----------

function rangeMatrix(sheet: SheetView, r1: number, c1: number, r2: number, c2: number): Matrix {
  // Clip unbounded ends (A:A, 1:1) to the used area; cells beyond it are empty anyway.
  const rEnd = Math.min(r2, Math.max(sheet.maxRow, r1))
  const cEnd = Math.min(c2, Math.max(sheet.maxCol, c1))
  const rows = rEnd - r1 + 1
  const cols = cEnd - c1 + 1
  return new Matrix(
    rows,
    cols,
    (r, c) => (r < rows && c < cols ? sheet.valueAt(r1 + r, c1 + c) : null),
    (cb) => {
      if (rows * cols > sheet.size * 2) {
        sheet.forEachCell((row, col, v) => {
          if (v !== null && row >= r1 && row <= rEnd && col >= c1 && col <= cEnd) cb(v, row - r1, col - c1)
        })
      } else {
        for (let r = 0; r < rows; r++)
          for (let c = 0; c < cols; c++) {
            const v = sheet.valueAt(r1 + r, c1 + c)
            if (v !== null) cb(v, r, c)
          }
      }
    },
    { row: r1, col: c1 },
    (r) => sheet.rowState(r1 + r),
  )
}

export function evaluate(node: Node | null, ctx: EvalContext, fns: FnRegistry): Value {
  const ev = (n: Node | null): Value => evaluate(n, ctx, fns)
  if (node === null) return null
  switch (node.t) {
    case 'num':
    case 'str':
    case 'bool':
      return node.v
    case 'err':
      throw new EvalError(err(node.v))
    case 'ref': {
      const sheet = ctx.getSheet(node.sheet === undefined ? ctx.sheet : node.sheet.toLowerCase())
      if (!sheet) raise('#REF!', `Unknown sheet "${node.sheet}"`)
      const { a, b } = node
      if (!b) return sheet.valueAt(a.row!, a.col!)
      const r1 = Math.min(a.row ?? 0, b.row ?? 0)
      const r2 = a.row === null || b.row === null ? MAX_ROWS - 1 : Math.max(a.row, b.row)
      const c1 = Math.min(a.col ?? 0, b.col ?? 0)
      const c2 = a.col === null || b.col === null ? MAX_COLS - 1 : Math.max(a.col, b.col)
      return rangeMatrix(sheet, r1, c1, r2, c2)
    }
    case 'name': {
      const def = ctx.getName(node.name.toLowerCase(), ctx.sheet)
      if (!def) raise('#NAME?', `Unknown name "${node.name}"`)
      if (ctx.nameDepth > 32) raise('#CYCLE!')
      return evaluate(def, { ...ctx, nameDepth: ctx.nameDepth + 1 }, fns)
    }
    case 'unary': {
      const x = ev(node.x)
      const f = node.op === '-' ? (v: Scalar) => -toNumber(v) : node.op === '%' ? (v: Scalar) => clean(toNumber(v) / 100) : (v: Scalar) => (isError(v) ? toNumber(v) : v)
      return lift(x, null, (v) => f(v))
    }
    case 'binary': {
      const { op } = node
      return lift(ev(node.l), ev(node.r), (x, y) => binaryScalar(op, x, y))
    }
    case 'array':
      return Matrix.of(node.rows.map((row) => row.map((n) => scalar(ev(n)))))
    case 'call': {
      const spec = fns.get(node.fn)
      if (!spec) raise('#NAME?', `Unknown function ${node.fn}`)
      if (spec.lazy) return spec.lazy(node.args, ctx, ev)
      return spec.fn!(node.args.map(ev), ctx)
    }
  }
}

/** Largest array a single formula may fill into the grid. */
export const MAX_SPILL = 1_000_000

/**
 * Evaluate a formula for a cell that may fill its neighbours: never throws.
 * A computed array (anything but a plain reference to a range) larger than one
 * cell comes back as `array`, to be laid out from the formula's cell; a range
 * reference keeps its implicit intersection, as it always had.
 */
export function evaluateFormula(node: Node, ctx: EvalContext, fns: FnRegistry): { value: Scalar; array?: Scalar[][] } {
  try {
    const v = evaluate(node, ctx, fns)
    if (v instanceof Matrix && !v.origin && (v.rows > 1 || v.cols > 1)) {
      if (v.rows * v.cols > MAX_SPILL) return { value: err('#NUM!', 'Array too large') }
      const array = v.toArray()
      for (const row of array) for (let c = 0; c < row.length; c++) if (typeof row[c] === 'number' && !isFinite(row[c] as number)) row[c] = err('#NUM!')
      return { value: array[0]![0] ?? null, array }
    }
    const one = scalar(v, ctx)
    return { value: one === null ? 0 : typeof one === 'number' && !isFinite(one) ? err('#NUM!') : one }
  } catch (e) {
    if (e instanceof EvalError) return { value: e.value }
    if (e instanceof RangeError) return { value: err('#ERROR!', 'Formula too deeply nested') }
    throw e
  }
}

/** Evaluate a formula for a cell: never throws, always yields one scalar. */
export function evaluateCell(node: Node, ctx: EvalContext, fns: FnRegistry): Scalar {
  try {
    const v = scalar(evaluate(node, ctx, fns), ctx)
    // A formula that resolves to an empty cell shows 0, as in Excel.
    return v === null ? 0 : typeof v === 'number' && !isFinite(v) ? err('#NUM!') : v
  } catch (e) {
    if (e instanceof EvalError) return e.value
    if (e instanceof RangeError) return err('#ERROR!', 'Formula too deeply nested')
    throw e
  }
}
