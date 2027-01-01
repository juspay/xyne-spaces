import { isError, type Scalar } from '@xyne-sheets/core'

/**
 * Chart computation: pure functions from a block of cell values to what a
 * chart draws. No workbook, no DOM, so it can be tested on its own and moved
 * to a worker.
 */

export const CHART_TYPES = ['column', 'bar', 'line', 'area', 'pie', 'scatter'] as const
export type ChartType = (typeof CHART_TYPES)[number]

export interface ChartSeries {
  name: string
  /** One value per category; null where the cell is empty, text or an error. */
  values: (number | null)[]
}

export interface ChartData {
  categories: string[]
  series: ChartSeries[]
}

export interface ChartLayout {
  /** The first row of the source holds series names. */
  headers: boolean
  /** The first column of the source holds category labels. */
  labels: boolean
}

const num = (v: Scalar): number | null => (typeof v === 'number' && isFinite(v) ? v : null)

/** Guess whether the block has a header row and a label column, the way a person would read it. */
export function detectLayout(cells: Scalar[][]): ChartLayout {
  const rows = cells.length
  const cols = cells[0]?.length ?? 0
  if (rows === 0 || cols === 0) return { headers: false, labels: false }
  const text = (v: Scalar) => typeof v === 'string' && v !== ''
  // A label column: the first column is not numeric below the first row, and there is another column to plot.
  const labels = cols > 1 && cells.slice(1).some((r) => text(r[0]!)) && !cells.slice(1).some((r) => num(r[0]!) !== null)
  // A header row: some cell of the first row is text, and there is another row to plot.
  const headers = rows > 1 && cells[0]!.slice(labels ? 1 : 0).some(text)
  return { headers, labels }
}

/**
 * Split a block of cells into categories and series. Each column is a series;
 * `text(r, c)` gives the displayed text of a cell, for labels.
 */
export function chartData(cells: Scalar[][], layout: ChartLayout, text: (row: number, col: number) => string = (r, c) => String(cells[r]![c] ?? '')): ChartData {
  const rows = cells.length
  const cols = cells[0]?.length ?? 0
  const r0 = layout.headers ? 1 : 0
  const c0 = layout.labels ? 1 : 0
  const categories: string[] = []
  for (let r = r0; r < rows; r++) categories.push(layout.labels ? text(r, 0) : String(r - r0 + 1))
  const series: ChartSeries[] = []
  for (let c = c0; c < cols; c++) {
    const values: (number | null)[] = []
    for (let r = r0; r < rows; r++) values.push(num(cells[r]![c]!))
    const name = layout.headers ? text(0, c) : ''
    series.push({ name: name === '' ? `Series ${c - c0 + 1}` : name, values })
  }
  return { categories, series }
}

export interface Scale {
  min: number
  max: number
  ticks: number[]
}

/** An axis that starts and ends on round numbers and always includes zero for bars. */
export function niceScale(lo: number, hi: number, includeZero = true, target = 5): Scale {
  if (!isFinite(lo) || !isFinite(hi)) (lo = 0), (hi = 1)
  if (includeZero) (lo = Math.min(0, lo)), (hi = Math.max(0, hi))
  if (lo === hi) (lo -= 1), (hi += 1)
  const raw = (hi - lo) / target
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag
  const min = Math.floor(lo / step) * step
  const max = Math.ceil(hi / step) * step
  const ticks: number[] = []
  // Multiply rather than accumulate so 0.1 steps do not drift.
  for (let i = 0; min + i * step <= max + step / 2; i++) ticks.push(parseFloat((min + i * step).toPrecision(12)))
  return { min, max, ticks }
}

/** The smallest and largest plotted value, ignoring gaps. */
export function extent(series: ChartSeries[]): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const s of series) for (const v of s.values) if (v !== null) (lo = Math.min(lo, v)), (hi = Math.max(hi, v))
  return lo === Infinity ? [0, 1] : [lo, hi]
}

/** Short axis label: 1500000 -> "1.5M". */
export function shortNumber(v: number): string {
  const a = Math.abs(v)
  const f = (n: number, s: string) => `${parseFloat(n.toPrecision(3))}${s}`
  if (a >= 1e9) return f(v / 1e9, 'B')
  if (a >= 1e6) return f(v / 1e6, 'M')
  if (a >= 1e4) return f(v / 1e3, 'k')
  return String(parseFloat(v.toPrecision(6)))
}
