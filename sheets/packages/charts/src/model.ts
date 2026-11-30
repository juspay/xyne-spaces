import { formatValue, normRange, type CellAddress, type RangePos, type Scalar } from '@ysheet/core'
import { Formatting, SnapshotParts, type Axis, type Workbook } from '@ysheet/model'
import { CHART_TYPES, chartData, detectLayout, type ChartData, type ChartLayout, type ChartType } from './index'

/**
 * Charts in a workbook.
 *
 * Storage: `ysheet.charts`, one entry per (chart, attribute), keyed
 * `chartId|attribute`. Separate attributes mean one person can move a chart
 * while another changes its type and both edits survive.
 *
 *   id|src    the data: sheet id and the ids of two opposite corners
 *   id|box    where it floats: sheet id, anchor cell ids, pixel offset in that cell, size
 *   id|type   chart type
 *   id|title  title text
 *   id|opts   layout flags (header row, label column, stacked)
 *
 * A chart exists while it has both `src` and `box`; anything else left behind
 * by a concurrent delete is ignored. Everything is anchored to ids, so a
 * chart follows its data and keeps its place when rows are inserted. What it
 * draws is never stored: each replica reads the values from its own engine.
 */
type StoredSrc = [sheet: string, r1: string, c1: string, r2: string, c2: string]
type StoredBox = [sheet: string, row: string, col: string, dx: number, dy: number, w: number, h: number]
interface StoredOpts {
  headers?: boolean
  labels?: boolean
  stacked?: boolean
}

export interface ChartOptions extends ChartLayout {
  stacked: boolean
}

/** A chart resolved against the grid as it is now. */
export interface ChartInfo {
  id: string
  sheetId: string
  /** The cell its top-left corner hangs from, and the offset inside that cell. */
  anchor: { row: number; col: number; dx: number; dy: number }
  width: number
  height: number
  type: ChartType
  title: string
  options: ChartOptions
  /** Null when the data it pointed at was deleted. */
  source: { sheetId: string; range: RangePos } | null
}

export interface ChartPatch {
  type?: ChartType
  title?: string
  options?: Partial<ChartOptions>
  source?: { sheetId: string; range: RangePos }
  anchor?: { row: number; col: number; dx?: number; dy?: number }
  width?: number
  height?: number
}

/** A chart as written to files: positions instead of ids. */
interface SavedChart {
  sheet: number
  anchor: { row: number; col: number; dx: number; dy: number }
  width: number
  height: number
  type: ChartType
  title: string
  options: ChartOptions
  source: { sheet: number; range: RangePos } | null
}

const ATTRS = ['src', 'box', 'type', 'title', 'opts'] as const
const MIN_W = 160
const MIN_H = 120
export const DEFAULT_CHART_SIZE = { width: 480, height: 300 }

const key = (id: string, attr: (typeof ATTRS)[number]) => `${id}|${attr}`
const idOf = (k: string) => k.slice(0, k.lastIndexOf('|'))

export class Charts {
  private readonly map
  /** What each chart draws, kept until its source changes. */
  private readonly cache = new Map<string, ChartData>()

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<unknown>('ysheet.charts', {
      onChange: (keys) => {
        for (const k of keys) this.cache.delete(idOf(k))
        return 'layout'
      },
    })
    // Positions moved, or the engine was reloaded: every cached series is stale.
    wb.hooks.load.add(() => this.cache.clear())
    wb.hooks.recalc.add((changed) => {
      this.invalidate(changed)
      return []
    })
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => this.onDeleteAxis(sheetId, axis, doomed))
    wb.hooks.removeSheet.add((sheetId) => {
      for (const id of this.ids()) if ((this.map.get(key(id, 'box')) as StoredBox | undefined)?.[0] === sheetId) this.drop(id)
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(SnapshotParts).add({
      key: 'charts',
      save: () => {
        const sheets = wb.sheetIds
        const saved: SavedChart[] = this.list().map((c) => ({
          sheet: sheets.indexOf(c.sheetId),
          anchor: c.anchor,
          width: c.width,
          height: c.height,
          type: c.type,
          title: c.title,
          options: c.options,
          source: c.source ? { sheet: sheets.indexOf(c.source.sheetId), range: c.source.range } : null,
        }))
        return saved.length ? saved : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const c of data as SavedChart[]) {
          const sheetId = sheetIds[c.sheet]
          const src = c.source ? sheetIds[c.source.sheet] : undefined
          if (sheetId === undefined || !c.source || src === undefined) continue
          this.add(sheetId, c.anchor.row, c.anchor.col, src, c.source.range, { type: c.type, title: c.title, options: c.options, width: c.width, height: c.height, anchor: c.anchor })
        }
      },
    })
  }

  private ids(): string[] {
    const out: string[] = []
    for (const k of this.map.keys()) if (k.endsWith('|src') && this.map.has(key(idOf(k), 'box'))) out.push(idOf(k))
    return out
  }

  private drop(id: string): void {
    for (const a of ATTRS) this.map.delete(key(id, a))
  }

  /** Forget the series of every chart whose source a recalculation touched. */
  private invalidate(changed: CellAddress[] | null): void {
    if (this.cache.size === 0) return
    if (changed === null) return this.cache.clear()
    for (const id of [...this.cache.keys()]) {
      const src = this.source(id)
      if (!src || changed.some((c) => c.sheet === src.sheetId && c.row >= src.range.r1 && c.row <= src.range.r2 && c.col >= src.range.c1 && c.col <= src.range.c2)) this.cache.delete(id)
    }
  }

  /**
   * Rows or columns are going. A chart hanging from one of them moves to the
   * next one that stays; a source that rested on one is pulled in to what is
   * left, and only loses its data when nothing is.
   */
  private onDeleteAxis(sheetId: string, axis: Axis, doomed: ReadonlySet<string>): void {
    const ids = this.wb.axisIds(sheetId, axis)
    const survivor = (from: number, step: 1 | -1): string | undefined => {
      for (let i = from; i >= 0 && i < ids.length; i += step) if (!doomed.has(ids[i]!)) return ids[i]
      return undefined
    }
    const index = (id: string) => (axis === 'rows' ? this.wb.rowIndex(sheetId, id) : this.wb.colIndex(sheetId, id))
    for (const id of this.ids()) {
      const box = this.map.get(key(id, 'box')) as StoredBox
      const at = axis === 'rows' ? 1 : 2
      if (box[0] === sheetId && doomed.has(box[at] as string)) {
        const i = index(box[at] as string)
        const next = i === undefined ? undefined : (survivor(i, 1) ?? survivor(i, -1))
        if (next !== undefined) {
          const moved = [...box] as StoredBox
          moved[at] = next
          // The offset was relative to the cell that is going.
          moved[axis === 'rows' ? 4 : 3] = 0
          this.map.set(key(id, 'box'), moved)
        }
      }
      const src = this.map.get(key(id, 'src')) as StoredSrc
      const a = axis === 'rows' ? 1 : 2
      const b = axis === 'rows' ? 3 : 4
      if (src[0] === sheetId && (doomed.has(src[a] as string) || doomed.has(src[b] as string))) {
        const ia = index(src[a] as string)
        const ib = index(src[b] as string)
        if (ia === undefined || ib === undefined) continue
        const lo = survivor(Math.min(ia, ib), 1)
        const hi = survivor(Math.max(ia, ib), -1)
        const iLo = lo === undefined ? undefined : index(lo)
        const iHi = hi === undefined ? undefined : index(hi)
        // Nothing of the range survives when the ends cross or leave it.
        if (lo === undefined || hi === undefined || iLo === undefined || iHi === undefined || iLo > iHi || iLo > Math.max(ia, ib) || iHi < Math.min(ia, ib)) continue
        const next = [...src] as StoredSrc
        next[a] = lo
        next[b] = hi
        this.map.set(key(id, 'src'), next)
      }
    }
  }

  private source(id: string): { sheetId: string; range: RangePos } | null {
    const src = this.map.get(key(id, 'src')) as StoredSrc | undefined
    if (!src || !this.wb.hasSheet(src[0])) return null
    const wb = this.wb
    const r1 = wb.rowIndex(src[0], src[1])
    const c1 = wb.colIndex(src[0], src[2])
    const r2 = wb.rowIndex(src[0], src[3])
    const c2 = wb.colIndex(src[0], src[4])
    return r1 === undefined || c1 === undefined || r2 === undefined || c2 === undefined ? null : { sheetId: src[0], range: normRange(r1, c1, r2, c2) }
  }

  get(id: string): ChartInfo | undefined {
    const box = this.map.get(key(id, 'box')) as StoredBox | undefined
    if (!box || !this.map.has(key(id, 'src')) || !this.wb.hasSheet(box[0])) return undefined
    const row = this.wb.rowIndex(box[0], box[1])
    const col = this.wb.colIndex(box[0], box[2])
    if (row === undefined || col === undefined) return undefined
    const type = this.map.get(key(id, 'type')) as ChartType | undefined
    const opts = (this.map.get(key(id, 'opts')) ?? {}) as StoredOpts
    return {
      id,
      sheetId: box[0],
      anchor: { row, col, dx: box[3], dy: box[4] },
      width: box[5],
      height: box[6],
      type: type !== undefined && CHART_TYPES.includes(type) ? type : 'column',
      title: String(this.map.get(key(id, 'title')) ?? ''),
      options: { headers: opts.headers === true, labels: opts.labels === true, stacked: opts.stacked === true },
      source: this.source(id),
    }
  }

  /** Every chart, or those floating over one sheet. */
  list(sheetId?: string): ChartInfo[] {
    return this.ids()
      .map((id) => this.get(id))
      .filter((c): c is ChartInfo => c !== undefined && (sheetId === undefined || c.sheetId === sheetId))
  }

  /** What the chart draws, as of the last recalculation. Cached until its source changes. */
  data(id: string): ChartData | null {
    const cached = this.cache.get(id)
    if (cached) return cached
    const info = this.get(id)
    if (!info?.source) return null
    const { sheetId, range } = info.source
    const fmt = this.wb.use(Formatting)
    const cells: Scalar[][] = []
    for (let r = range.r1; r <= range.r2; r++) {
      const line: Scalar[] = []
      for (let c = range.c1; c <= range.c2; c++) line.push(this.wb.getValue(sheetId, r, c))
      cells.push(line)
    }
    const text = (r: number, c: number) => formatValue(cells[r]![c]!, fmt.getStyle(sheetId, range.r1 + r, range.c1 + c)?.numFmt, { date1904: this.wb.date1904 })
    const data = chartData(cells, info.options, text)
    this.cache.set(id, data)
    return data
  }

  /** Create a chart of `source`, with its top-left corner at the given cell. Layout is guessed from the data unless given. */
  add(sheetId: string, row: number, col: number, sourceSheetId: string, source: RangePos, spec: ChartPatch = {}): string {
    const wb = this.wb
    const id = wb.newId()
    wb.batch(() => {
      wb.ensureSize(sheetId, row + 1, col + 1)
      const r = wb.clip(sourceSheetId, source)
      const cells: Scalar[][] = []
      for (let y = r.r1; y <= r.r2; y++) {
        const line: Scalar[] = []
        for (let x = r.c1; x <= r.c2; x++) line.push(wb.getValue(sourceSheetId, y, x))
        cells.push(line)
      }
      const guess = detectLayout(cells)
      const opts: StoredOpts = { headers: spec.options?.headers ?? guess.headers, labels: spec.options?.labels ?? guess.labels, stacked: spec.options?.stacked ?? false }
      this.map.set(key(id, 'src'), [sourceSheetId, wb.rowId(sourceSheetId, r.r1)!, wb.colId(sourceSheetId, r.c1)!, wb.rowId(sourceSheetId, r.r2)!, wb.colId(sourceSheetId, r.c2)!] satisfies StoredSrc)
      this.map.set(key(id, 'box'), [
        sheetId,
        wb.rowId(sheetId, row)!,
        wb.colId(sheetId, col)!,
        Math.max(0, Math.round(spec.anchor?.dx ?? 0)),
        Math.max(0, Math.round(spec.anchor?.dy ?? 0)),
        Math.max(MIN_W, Math.round(spec.width ?? DEFAULT_CHART_SIZE.width)),
        Math.max(MIN_H, Math.round(spec.height ?? DEFAULT_CHART_SIZE.height)),
      ] satisfies StoredBox)
      this.map.set(key(id, 'type'), spec.type ?? 'column')
      if (spec.title) this.map.set(key(id, 'title'), spec.title)
      this.map.set(key(id, 'opts'), opts)
    })
    return id
  }

  /** Change a chart. Each part of the patch touches only its own attribute. */
  update(id: string, patch: ChartPatch): void {
    const wb = this.wb
    const box = this.map.get(key(id, 'box')) as StoredBox | undefined
    if (!box || !this.map.has(key(id, 'src'))) return
    wb.batch(() => {
      if (patch.type !== undefined) this.map.set(key(id, 'type'), patch.type)
      if (patch.title !== undefined) this.map.set(key(id, 'title'), patch.title)
      if (patch.options) this.map.set(key(id, 'opts'), { ...((this.map.get(key(id, 'opts')) ?? {}) as StoredOpts), ...patch.options })
      if (patch.source) {
        const s = patch.source.sheetId
        const r = wb.clip(s, patch.source.range)
        this.map.set(key(id, 'src'), [s, wb.rowId(s, r.r1)!, wb.colId(s, r.c1)!, wb.rowId(s, r.r2)!, wb.colId(s, r.c2)!] satisfies StoredSrc)
      }
      if (patch.anchor || patch.width !== undefined || patch.height !== undefined) {
        const next = [...box] as StoredBox
        if (patch.anchor) {
          const row = wb.rowId(box[0], patch.anchor.row)
          const col = wb.colId(box[0], patch.anchor.col)
          if (row !== undefined && col !== undefined) {
            next[1] = row
            next[2] = col
            next[3] = Math.max(0, Math.round(patch.anchor.dx ?? 0))
            next[4] = Math.max(0, Math.round(patch.anchor.dy ?? 0))
          }
        }
        if (patch.width !== undefined) next[5] = Math.max(MIN_W, Math.round(patch.width))
        if (patch.height !== undefined) next[6] = Math.max(MIN_H, Math.round(patch.height))
        this.map.set(key(id, 'box'), next)
      }
    })
  }

  remove(id: string): void {
    if (this.map.has(key(id, 'box')) || this.map.has(key(id, 'src'))) this.wb.batch(() => this.drop(id))
  }
}
