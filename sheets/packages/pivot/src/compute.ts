import { err, formatGeneral, isError, type Scalar } from '@xyne-sheets/core'

/**
 * Pivot tables as a pure function: a table of records in, a table of
 * aggregates out. It knows nothing about sheets, Yjs or the DOM, so it can
 * be tested on its own and later moved into the Rust engine unchanged.
 */

export type Aggregation = 'sum' | 'count' | 'counta' | 'average' | 'min' | 'max'

export const AGGREGATIONS: readonly Aggregation[] = ['sum', 'count', 'counta', 'average', 'min', 'max']

export interface PivotSpec {
  /** Source column indexes to group by, outermost first. */
  rows: number[]
  cols: number[]
  values: { field: number; agg: Aggregation }[]
  /** Records whose value in `field` is in `exclude` (compared by `keyOf`) are dropped. */
  filters?: { field: number; exclude: string[] }[]
  /** Append a grand-total row and column. Default true. */
  totals?: boolean
}

export interface PivotResult {
  /** Rectangular output, top-left first. */
  cells: Scalar[][]
  /** How many leading rows / columns are headers (for styling). */
  headerRows: number
  headerCols: number
}

const MAX_OUTPUT_CELLS = 500_000

/** Stable identity of a value for grouping: 1 and "1" are different groups, "a" and "A" the same. */
export function keyOf(v: Scalar): string {
  if (v === null) return 'e'
  if (typeof v === 'number') return 'n' + v
  if (typeof v === 'boolean') return v ? 'bT' : 'bF'
  if (isError(v)) return 'x' + v.error
  return 's' + v.toLowerCase()
}

const RANK: Record<string, number> = { n: 0, s: 1, b: 2, x: 3, e: 4 }

/** Order of group headings: numbers, then text, then booleans, errors, blanks last. */
function compareValues(a: Scalar, b: Scalar): number {
  const ka = keyOf(a)
  const kb = keyOf(b)
  const r = RANK[ka[0]!]! - RANK[kb[0]!]!
  if (r !== 0) return r
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return ka < kb ? -1 : ka > kb ? 1 : 0
}

class Acc {
  sum = 0
  count = 0 // numeric values
  counta = 0 // non-empty values
  min = Infinity
  max = -Infinity
  error: Scalar = null
  add(v: Scalar): void {
    if (v === null) return
    this.counta++
    if (isError(v)) this.error ??= v
    else if (typeof v === 'number') {
      this.sum += v
      this.count++
      if (v < this.min) this.min = v
      if (v > this.max) this.max = v
    }
  }
  result(agg: Aggregation): Scalar {
    if (agg === 'counta') return this.counta
    if (agg === 'count') return this.count
    if (this.error) return this.error
    if (this.count === 0) return agg === 'sum' ? 0 : null
    switch (agg) {
      case 'sum':
        return parseFloat(this.sum.toPrecision(15))
      case 'average':
        return parseFloat((this.sum / this.count).toPrecision(15))
      case 'min':
        return this.min
      default:
        return this.max
    }
  }
}

const AGG_LABEL: Record<Aggregation, string> = { sum: 'Sum', count: 'Count', counta: 'Count', average: 'Average', min: 'Min', max: 'Max' }

function label(v: Scalar): Scalar {
  return v === null ? '(blank)' : v
}

interface Group {
  values: Scalar[]
  key: string
}

/**
 * Compute a pivot table. `data[0]` is the header row; every later row is a record.
 *
 * Layout (tabular form): one column per row field, then one column per
 * (column-group x value). Column fields stack as header rows.
 */
export function computePivot(data: Scalar[][], spec: PivotSpec): PivotResult {
  const header = data[0] ?? []
  const name = (i: number) => {
    const h = header[i]
    return h === null || h === undefined ? `Column ${i + 1}` : typeof h === 'string' ? h : isError(h) ? h.error : typeof h === 'number' ? formatGeneral(h) : String(h).toUpperCase()
  }
  const { rows, cols, values } = spec
  const totals = spec.totals !== false
  if (rows.length === 0 && cols.length === 0 && values.length === 0) {
    return { cells: [['Empty pivot table: add row, column and value fields']], headerRows: 1, headerCols: 0 }
  }
  const filters = (spec.filters ?? []).map((f) => ({ field: f.field, exclude: new Set(f.exclude) }))

  const rowGroups = new Map<string, Group>()
  const colGroups = new Map<string, Group>()
  const accs = new Map<string, Acc[]>()
  const accFor = (key: string): Acc[] => {
    let a = accs.get(key)
    if (!a) accs.set(key, (a = values.map(() => new Acc())))
    return a
  }
  const groupOf = (map: Map<string, Group>, rec: Scalar[], fields: number[]): string => {
    let key = ''
    for (const f of fields) key += keyOf(rec[f] ?? null) + '\u0001'
    if (!map.has(key)) map.set(key, { key, values: fields.map((f) => rec[f] ?? null) })
    return key
  }

  for (let r = 1; r < data.length; r++) {
    const rec = data[r]!
    if (filters.some((f) => f.exclude.has(keyOf(rec[f.field] ?? null)))) continue
    if (rec.every((v) => v === null)) continue // trailing blank rows of a generous source range
    const rk = groupOf(rowGroups, rec, rows)
    const ck = groupOf(colGroups, rec, cols)
    // Each record feeds its cell, its row total, its column total and the grand total.
    for (const key of [rk + '|' + ck, rk + '|*', '*|' + ck, '*|*']) {
      const a = accFor(key)
      for (let i = 0; i < values.length; i++) a[i]!.add(rec[values[i]!.field] ?? null)
    }
  }

  const sorted = (map: Map<string, Group>) =>
    [...map.values()].sort((a, b) => {
      for (let i = 0; i < a.values.length; i++) {
        const d = compareValues(a.values[i]!, b.values[i]!)
        if (d !== 0) return d
      }
      return 0
    })
  const rowList = sorted(rowGroups)
  const colList = cols.length ? sorted(colGroups) : [{ key: '', values: [] as Scalar[] }]
  if (!cols.length && colGroups.size === 0) colGroups.set('', colList[0]!)

  const nVal = Math.max(1, values.length)
  const leftCols = Math.max(1, rows.length)
  const showValueRow = values.length > 1 || cols.length === 0
  const headerRows = cols.length + (showValueRow ? 1 : 0) || 1
  const colTotal = totals && cols.length > 0
  const width = leftCols + (colList.length + (colTotal ? 1 : 0)) * nVal
  const height = headerRows + rowList.length + (totals ? 1 : 0)
  if (width * height > MAX_OUTPUT_CELLS) {
    return { cells: [[err('#ERROR!', 'Pivot table is too large; add filters or remove a field')]], headerRows: 1, headerCols: 0 }
  }

  const out: Scalar[][] = Array.from({ length: height }, () => new Array<Scalar>(width).fill(null))
  const valueLabel = (i: number) => (values[i] ? `${AGG_LABEL[values[i]!.agg]} of ${name(values[i]!.field)}` : '')

  // Header: column-field values stacked, then (if needed) a row naming each value.
  colList.forEach((g, ci) => {
    for (let level = 0; level < cols.length; level++) out[level]![leftCols + ci * nVal] = label(g.values[level]!)
    if (showValueRow) for (let v = 0; v < values.length; v++) out[headerRows - 1]![leftCols + ci * nVal + v] = valueLabel(v)
  })
  if (colTotal) {
    const x = leftCols + colList.length * nVal
    out[0]![x] = 'Grand Total'
    if (showValueRow) for (let v = 0; v < values.length; v++) out[headerRows - 1]![x + v] = valueLabel(v)
  }
  rows.forEach((f, i) => (out[headerRows - 1]![i] = name(f)))
  // With a single value and column fields there is no value row, so name the value in the corner.
  if (!showValueRow && rows.length === 0 && values[0]) out[headerRows - 1]![0] = valueLabel(0)

  const fillRow = (y: number, rk: string) => {
    colList.forEach((g, ci) => {
      const a = accs.get(rk + '|' + g.key)
      for (let v = 0; v < values.length; v++) out[y]![leftCols + ci * nVal + v] = a ? a[v]!.result(values[v]!.agg) : null
    })
    if (colTotal) {
      const a = accs.get(rk + '|*')
      for (let v = 0; v < values.length; v++) out[y]![leftCols + colList.length * nVal + v] = a ? a[v]!.result(values[v]!.agg) : null
    }
  }
  rowList.forEach((g, ri) => {
    const y = headerRows + ri
    // Repeat a heading only where it changes from the row above, like a printed report.
    const prev = rowList[ri - 1]
    let same = true
    g.values.forEach((v, i) => {
      same = same && !!prev && keyOf(prev.values[i]!) === keyOf(v)
      if (!same) out[y]![i] = label(v)
    })
    if (rows.length === 0) out[y]![0] = 'Total'
    fillRow(y, g.key)
  })
  if (totals) {
    const y = headerRows + rowList.length
    out[y]![0] = 'Grand Total'
    if (rows.length > 0 || rowList.length === 0) fillRow(y, '*')
    else out.pop() // no row fields: the single "Total" row already is the grand total
  }
  return { cells: out, headerRows, headerCols: leftCols }
}

/** Distinct values of one source column, for building a filter list. */
export function distinctValues(data: Scalar[][], field: number, limit = 500): { key: string; value: Scalar }[] {
  const seen = new Map<string, Scalar>()
  for (let r = 1; r < data.length && seen.size < limit; r++) {
    const v = data[r]![field] ?? null
    const k = keyOf(v)
    if (!seen.has(k)) seen.set(k, v)
  }
  return [...seen].map(([key, value]) => ({ key, value })).sort((a, b) => compareValues(a.value, b.value))
}
