import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT, normRange, type RangePos } from '@xyne-sheets/core'
import { sheetKey, splitSheetKey } from './schema'
import type { Axis, Workbook } from './workbook'

/** Answers the size of a row or column, or undefined to leave it to the next in line. */
export type SizeOverride = (sheetId: string, axis: Axis, id: string) => number | undefined

/**
 * Row heights and column widths.
 * Storage: `xyne-sheets.sizes`, keyed `sheetId/r/rowId` and `sheetId/c/colId`.
 */
export class Sizes {
  private readonly map
  private readonly cache = new Map<string, Float64Array>()
  private readonly overrides: { fn: SizeOverride; active: () => boolean }[] = []

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<number>('xyne-sheets.sizes', {
      onChange: () => {
        this.cache.clear()
        return 'layout'
      },
    })
    // Rows or columns moved: every prefix sum is stale.
    wb.hooks.load.add(() => this.cache.clear())
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      for (const id of doomed) this.map.delete(this.key(sheetId, axis, id))
    })
    const dropSheet = (sheetId: string | null) => {
      for (const k of [...this.map.keys()]) if (sheetId === null || splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    }
    wb.hooks.removeSheet.add(dropSheet)
    wb.hooks.clear.add(() => dropSheet(null))
  }

  private key(sheetId: string, axis: Axis, id: string): string {
    return sheetKey(sheetId, `${axis === 'rows' ? 'r' : 'c'}/${id}`)
  }

  /**
   * Let another module decide the size of some rows or columns: a filter or an
   * outline hides rows by answering 0. Call `invalidate()` when the answers change.
   * `active` says whether the override has anything to say at all right now;
   * while none does, sizing a large sheet skips the per-row questions.
   */
  override(fn: SizeOverride, active: () => boolean = () => true): void {
    this.overrides.push({ fn, active })
    this.cache.clear()
  }
  invalidate(): void {
    this.cache.clear()
  }
  private sizeOf(sheetId: string, axis: Axis, id: string): number {
    for (const { fn } of this.overrides) {
      const v = fn(sheetId, axis, id)
      if (v !== undefined) return v
    }
    return this.map.get(this.key(sheetId, axis, id)) || (axis === 'rows' ? DEFAULT_ROW_HEIGHT : DEFAULT_COL_WIDTH)
  }

  colWidth(sheetId: string, col: number): number {
    const id = this.wb.colId(sheetId, col)
    return id === undefined ? DEFAULT_COL_WIDTH : this.sizeOf(sheetId, 'cols', id)
  }
  rowHeight(sheetId: string, row: number): number {
    const id = this.wb.rowId(sheetId, row)
    return id === undefined ? DEFAULT_ROW_HEIGHT : this.sizeOf(sheetId, 'rows', id)
  }

  setColWidth(sheetId: string, col: number, width: number, count = 1): void {
    this.set(sheetId, 'cols', col, count, width, 20, 1000)
  }
  setRowHeight(sheetId: string, row: number, height: number, count = 1): void {
    this.set(sheetId, 'rows', row, count, height, 12, 600)
  }
  private set(sheetId: string, axis: Axis, at: number, count: number, size: number, min: number, max: number): void {
    const v = Math.round(Math.max(min, Math.min(max, size)))
    const ids = this.wb.axisIds(sheetId, axis).slice(at, at + count)
    this.wb.batch(() => ids.forEach((id) => this.map.set(this.key(sheetId, axis, id), v)))
  }

  /** Prefix sums of row heights / column widths: offsets[i] is where index i starts; length n+1. */
  offsets(sheetId: string, axis: Axis): Float64Array {
    const ids = this.wb.axisIds(sheetId, axis)
    const cacheKey = `${sheetId}/${axis}`
    const cached = this.cache.get(cacheKey)
    // The length check covers a grid that grew since the cache was filled.
    if (cached && cached.length === ids.length + 1) return cached
    const dflt = axis === 'rows' ? DEFAULT_ROW_HEIGHT : DEFAULT_COL_WIDTH
    const out = new Float64Array(ids.length + 1)
    // The common case - nothing sized, nothing overridden - skips the per-row lookups.
    const plain = this.map.size === 0 && !this.overrides.some((o) => o.active())
    for (let i = 0; i < ids.length; i++) out[i + 1] = out[i]! + (plain ? dflt : this.sizeOf(sheetId, axis, ids[i]!))
    this.cache.set(cacheKey, out)
    return out
  }

  /** Visit every explicitly sized row or column of a sheet. */
  forEach(sheetId: string, axis: Axis, cb: (index: number, size: number) => void): void {
    const prefix = sheetKey(sheetId, axis === 'rows' ? 'r/' : 'c/')
    this.map.forEach((size, k) => {
      if (!k.startsWith(prefix)) return
      const id = k.slice(prefix.length)
      const i = axis === 'rows' ? this.wb.rowIndex(sheetId, id) : this.wb.colIndex(sheetId, id)
      if (i !== undefined) cb(i, size)
    })
  }
}

/**
 * Rows and columns hidden by hand. They stay in the sheet and in formulas;
 * they just take no room on screen.
 * Storage: `xyne-sheets.hidden`, keyed `sheetId/r/rowId` and `sheetId/c/colId`.
 */
export class Hidden {
  private readonly map

  constructor(private readonly wb: Workbook) {
    const sizes = wb.use(Sizes)
    this.map = wb.shared<boolean>('xyne-sheets.hidden', {
      onChange: (keys, { rebuilt }) => {
        sizes.invalidate()
        // The engine is told too, for functions that leave hidden rows out. After a reload it was told everything already.
        if (!rebuilt) {
          let told = false
          for (const k of keys) {
            const [sheetId, rest] = splitSheetKey(k)
            if (!rest.startsWith('r/') || !wb.hasSheet(sheetId)) continue
            const row = wb.rowIndex(sheetId, rest.slice(2))
            if (row === undefined) continue
            wb.engine.setRowHidden(sheetId, row, 0, this.map.get(k) === true)
            told = true
          }
          if (told) wb.recalculate()
        }
        return 'layout'
      },
    })
    // A reload empties the engine, so it has to hear about every hidden row again.
    wb.hooks.load.add(() => {
      this.map.forEach((v, k) => {
        const [sheetId, rest] = splitSheetKey(k)
        if (v !== true || !rest.startsWith('r/') || !wb.hasSheet(sheetId)) return
        const row = wb.rowIndex(sheetId, rest.slice(2))
        if (row !== undefined) wb.engine.setRowHidden(sheetId, row, 0, true)
      })
    })
    sizes.override(
      (sheetId, axis, id) => (this.map.get(this.key(sheetId, axis, id)) === true ? 0 : undefined),
      () => this.map.size > 0,
    )
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      for (const id of doomed) this.map.delete(this.key(sheetId, axis, id))
    })
    const dropSheet = (sheetId: string | null) => {
      for (const k of [...this.map.keys()]) if (sheetId === null || splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    }
    wb.hooks.removeSheet.add(dropSheet)
    wb.hooks.clear.add(() => dropSheet(null))
  }

  private key(sheetId: string, axis: Axis, id: string): string {
    return sheetKey(sheetId, `${axis === 'rows' ? 'r' : 'c'}/${id}`)
  }

  isHidden(sheetId: string, axis: Axis, index: number): boolean {
    if (this.map.size === 0) return false
    const id = axis === 'rows' ? this.wb.rowId(sheetId, index) : this.wb.colId(sheetId, index)
    return id !== undefined && this.map.get(this.key(sheetId, axis, id)) === true
  }

  /** Hide or show `count` rows or columns starting at `at`. */
  set(sheetId: string, axis: Axis, at: number, count: number, hidden: boolean): void {
    const ids = this.wb.axisIds(sheetId, axis).slice(at, at + count)
    this.wb.batch(() => {
      for (const id of ids) {
        const k = this.key(sheetId, axis, id)
        if (hidden) this.map.set(k, true)
        else if (this.map.has(k)) this.map.delete(k)
      }
    })
  }

  /** Indexes of the hidden rows or columns of a sheet, ascending. */
  list(sheetId: string, axis: Axis): number[] {
    const out: number[] = []
    if (this.map.size === 0) return out
    const prefix = sheetKey(sheetId, axis === 'rows' ? 'r/' : 'c/')
    this.map.forEach((v, k) => {
      if (v !== true || !k.startsWith(prefix)) return
      const id = k.slice(prefix.length)
      const i = axis === 'rows' ? this.wb.rowIndex(sheetId, id) : this.wb.colIndex(sheetId, id)
      if (i !== undefined) out.push(i)
    })
    return out.sort((a, b) => a - b)
  }
}

/**
 * Frozen panes.
 * Storage: `xyne-sheets.view`, keyed `sheetId/frozenRows` and `sheetId/frozenCols`.
 */
export class View {
  private readonly map

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<number>('xyne-sheets.view', { onChange: () => 'layout' })
    const drop = (sheetId: string | null) => {
      for (const k of [...this.map.keys()]) if (sheetId === null || splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    }
    wb.hooks.removeSheet.add(drop)
    wb.hooks.clear.add(() => drop(null))
  }

  frozen(sheetId: string): { rows: number; cols: number } {
    return { rows: this.map.get(sheetKey(sheetId, 'frozenRows')) ?? 0, cols: this.map.get(sheetKey(sheetId, 'frozenCols')) ?? 0 }
  }

  setFrozen(sheetId: string, rows: number, cols: number): void {
    this.wb.batch(() => {
      this.map.set(sheetKey(sheetId, 'frozenRows'), rows)
      this.map.set(sheetKey(sheetId, 'frozenCols'), cols)
    })
  }
}

type StoredMerge = [rowId1: string, colId1: string, rowId2: string, colId2: string]

/**
 * Merged cells.
 * Storage: `xyne-sheets.merges`, keyed `sheetId/mergeId`, holding the ids of two opposite corners.
 */
export class Merges {
  private readonly map

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<StoredMerge>('xyne-sheets.merges', { onChange: () => 'layout' })
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      this.each(sheetId, (k, m) => {
        if (axis === 'rows' ? doomed.has(m[0]) || doomed.has(m[2]) : doomed.has(m[1]) || doomed.has(m[3])) this.map.delete(k)
      })
    })
    wb.hooks.removeSheet.add((sheetId) => this.each(sheetId, (k) => this.map.delete(k)))
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
  }

  private each(sheetId: string, cb: (key: string, m: StoredMerge) => void): void {
    for (const [k, m] of [...this.map.entries()]) if (splitSheetKey(k)[0] === sheetId) cb(k, m)
  }

  private resolve(sheetId: string, m: StoredMerge): RangePos | undefined {
    const a = this.wb.rowIndex(sheetId, m[0])
    const b = this.wb.colIndex(sheetId, m[1])
    const c = this.wb.rowIndex(sheetId, m[2])
    const d = this.wb.colIndex(sheetId, m[3])
    return a === undefined || b === undefined || c === undefined || d === undefined ? undefined : normRange(a, b, c, d)
  }

  list(sheetId: string): RangePos[] {
    const out: RangePos[] = []
    if (this.map.size === 0) return out
    this.each(sheetId, (_k, m) => {
      const r = this.resolve(sheetId, m)
      if (r) out.push(r)
    })
    return out
  }

  merge(sheetId: string, range: RangePos): void {
    const { r1, c1, r2, c2 } = this.wb.clip(sheetId, range)
    if (r1 === r2 && c1 === c2) return
    this.wb.batch(() => {
      this.unmerge(sheetId, range)
      const ids = [this.wb.rowId(sheetId, r1), this.wb.colId(sheetId, c1), this.wb.rowId(sheetId, r2), this.wb.colId(sheetId, c2)]
      if (ids.every((x) => x !== undefined)) this.map.set(sheetKey(sheetId, this.wb.newId()), ids as StoredMerge)
    })
  }

  /** Remove every merge that touches the range. */
  unmerge(sheetId: string, range: RangePos): void {
    this.wb.batch(() => {
      this.each(sheetId, (k, m) => {
        const r = this.resolve(sheetId, m)
        if (!r || (r.r1 <= range.r2 && range.r1 <= r.r2 && r.c1 <= range.c2 && range.c1 <= r.c2)) this.map.delete(k)
      })
    })
  }
}
