import { formatValue, normRange, type CellAddress, type RangePos, type Scalar } from '@xyne-sheets/core'
import { Formatting, Sizes, SnapshotParts, shrinkSpan, sheetKey, splitSheetKey, type Workbook } from '@xyne-sheets/model'
import { distinct, isActive, passes, type Criterion, type DistinctValue } from './index'

/**
 * A filter on a sheet: a range whose first row is a header, and a criterion
 * per column. Rows that fail any criterion take no room on screen.
 *
 * Storage: `xyne-sheets.filters`.
 *   sheetId/range        ids of two opposite corners of the filtered range
 *   sheetId/c/colId      that column's criterion
 * One key per column, so two people filtering different columns both count.
 *
 * Which rows are hidden is never stored: each replica works it out from the
 * criteria and its own computed values, and again whenever either changes.
 */
type StoredRange = [r1: string, c1: string, r2: string, c2: string]

export interface FilterInfo {
  sheetId: string
  /** Includes the header row. */
  range: RangePos
  /** Criteria by column index, only for columns that have one. */
  criteria: Map<number, Criterion>
}

interface SavedFilter {
  sheet: number
  range: RangePos
  criteria: { col: number; criterion: Criterion }[]
}

export class Filters {
  private readonly map
  /** sheetId -> ids of the rows filtered out. */
  private readonly out = new Map<string, Set<string>>()
  /** sheetId -> row indexes the engine has been told are filtered out. */
  private readonly told = new Map<string, Set<number>>()
  private telling = false
  private readonly sizes

  constructor(private readonly wb: Workbook) {
    this.sizes = wb.use(Sizes)
    this.map = wb.shared<unknown>('xyne-sheets.filters', {
      onChange: (_keys, { rebuilt }) => {
        // After a reload everything was worked out again already.
        if (!rebuilt) this.refresh(null)
        return 'layout'
      },
    })
    this.sizes.override(
      (sheetId, axis, id) => (axis === 'rows' && this.out.get(sheetId)?.has(id) ? 0 : undefined),
      () => this.out.size > 0,
    )
    // A reload empties the engine, so it has forgotten which rows are filtered out.
    wb.hooks.load.add(() => this.told.clear())
    wb.hooks.recalc.add((changed) => {
      this.refresh(changed)
      return []
    })
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      const r = this.map.get(sheetKey(sheetId, 'range')) as StoredRange | undefined
      if (!r) return
      const [a, b] = axis === 'rows' ? [0, 2] : [1, 3]
      const ends = shrinkSpan(wb, sheetId, axis, r[a]!, r[b]!, doomed)
      if (!ends) return this.drop(sheetId)
      if (ends[0] !== r[a] || ends[1] !== r[b]) {
        const next = [...r] as StoredRange
        next[a] = ends[0]
        next[b] = ends[1]
        this.map.set(sheetKey(sheetId, 'range'), next)
      }
      if (axis === 'cols') for (const id of doomed) this.map.delete(sheetKey(sheetId, `c/${id}`))
    })
    wb.hooks.removeSheet.add((sheetId) => this.drop(sheetId))
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(SnapshotParts).add({
      key: 'filters',
      save: () => {
        const saved: SavedFilter[] = []
        wb.sheetIds.forEach((id, sheet) => {
          const f = this.get(id)
          if (f) saved.push({ sheet, range: f.range, criteria: [...f.criteria].map(([col, criterion]) => ({ col: col - f.range.c1, criterion })) })
        })
        return saved.length ? saved : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const f of data as SavedFilter[]) {
          const id = sheetIds[f.sheet]
          if (id === undefined) continue
          this.set(id, f.range)
          for (const c of f.criteria) this.setCriterion(id, f.range.c1 + c.col, c.criterion)
        }
      },
    })
    if (this.map.size > 0) this.refresh(null)
  }

  private drop(sheetId: string): void {
    for (const k of [...this.map.keys()]) if (splitSheetKey(k)[0] === sheetId) this.map.delete(k)
  }

  /** The filter on a sheet, resolved against the grid as it is now. */
  get(sheetId: string): FilterInfo | undefined {
    const r = this.map.get(sheetKey(sheetId, 'range')) as StoredRange | undefined
    if (!r || !this.wb.hasSheet(sheetId)) return undefined
    const wb = this.wb
    const r1 = wb.rowIndex(sheetId, r[0])
    const c1 = wb.colIndex(sheetId, r[1])
    const r2 = wb.rowIndex(sheetId, r[2])
    const c2 = wb.colIndex(sheetId, r[3])
    if (r1 === undefined || c1 === undefined || r2 === undefined || c2 === undefined) return undefined
    const range = normRange(r1, c1, r2, c2)
    const criteria = new Map<number, Criterion>()
    for (let c = range.c1; c <= range.c2; c++) {
      const crit = this.map.get(sheetKey(sheetId, `c/${wb.colId(sheetId, c)}`)) as Criterion | undefined
      if (isActive(crit)) criteria.set(c, crit!)
    }
    return { sheetId, range, criteria }
  }

  /** Work out again which rows each filter hides. `changed` limits the work to filters a recalculation touched. */
  private refresh(changed: CellAddress[] | null): void {
    if (this.map.size === 0 && this.out.size === 0) return
    let moved = false
    const sheets = new Set<string>(this.out.keys())
    for (const k of this.map.keys()) sheets.add(splitSheetKey(k)[0])
    for (const sheetId of sheets) {
      const f = this.get(sheetId)
      const before = this.out.get(sheetId)
      if (!f || f.criteria.size === 0) {
        if (before) (this.out.delete(sheetId), (moved = true))
        continue
      }
      if (changed !== null && before && !changed.some((c) => c.sheet === sheetId && c.row > f.range.r1 && c.row <= f.range.r2 && f.criteria.has(c.col))) continue
      const fmt = this.wb.use(Formatting)
      const next = new Set<string>()
      for (let row = f.range.r1 + 1; row <= f.range.r2; row++) {
        for (const [col, crit] of f.criteria) {
          const v = this.wb.getValue(sheetId, row, col)
          if (!passes(v, this.text(fmt, sheetId, row, col, v), crit)) {
            next.add(this.wb.rowId(sheetId, row)!)
            break
          }
        }
      }
      if (!before || before.size !== next.size || [...next].some((id) => !before.has(id))) moved = true
      if (next.size > 0) this.out.set(sheetId, next)
      else this.out.delete(sheetId)
    }
    if (moved) this.sizes.invalidate()
    this.tellEngine()
  }

  /**
   * Functions like SUBTOTAL leave filtered rows out, so the engine has to know
   * which they are. Only the difference from what it was last told is sent.
   */
  private tellEngine(): void {
    if (this.telling) return
    let changed = false
    for (const sheetId of new Set([...this.out.keys(), ...this.told.keys()])) {
      if (!this.wb.hasSheet(sheetId)) {
        this.told.delete(sheetId)
        continue
      }
      const want = new Set<number>()
      for (const id of this.out.get(sheetId) ?? []) {
        const row = this.wb.rowIndex(sheetId, id)
        if (row !== undefined) want.add(row)
      }
      const had = this.told.get(sheetId) ?? new Set<number>()
      for (const row of had) if (!want.has(row)) (this.wb.engine.setRowHidden(sheetId, row, 1, false), (changed = true))
      for (const row of want) if (!had.has(row)) (this.wb.engine.setRowHidden(sheetId, row, 1, true), (changed = true))
      if (want.size > 0) this.told.set(sheetId, want)
      else this.told.delete(sheetId)
    }
    if (!changed) return
    this.telling = true
    try {
      this.wb.recalculate()
    } finally {
      this.telling = false
    }
  }

  private text(fmt: Formatting, sheetId: string, row: number, col: number, v: Scalar): string {
    return formatValue(v, fmt.getStyle(sheetId, row, col)?.numFmt, { date1904: this.wb.date1904 })
  }

  /** True when the filter is hiding this row. */
  isFilteredOut(sheetId: string, row: number): boolean {
    const set = this.out.get(sheetId)
    const id = set && this.wb.rowId(sheetId, row)
    return id !== undefined && set!.has(id)
  }

  /** How many data rows the filter shows, out of how many. */
  counts(sheetId: string): { shown: number; total: number } | undefined {
    const f = this.get(sheetId)
    if (!f) return undefined
    const total = f.range.r2 - f.range.r1
    return { shown: total - (this.out.get(sheetId)?.size ?? 0), total }
  }

  /** The distinct values of one filtered column, for its checklist. */
  values(sheetId: string, col: number): DistinctValue[] {
    const f = this.get(sheetId)
    if (!f || col < f.range.c1 || col > f.range.c2) return []
    const fmt = this.wb.use(Formatting)
    const values: Scalar[] = []
    const texts: string[] = []
    for (let row = f.range.r1 + 1; row <= f.range.r2; row++) {
      const v = this.wb.getValue(sheetId, row, col)
      values.push(v)
      texts.push(this.text(fmt, sheetId, row, col, v))
    }
    return distinct(values, texts)
  }

  /** Put a filter on a range (first row = headers), replacing any the sheet had. */
  set(sheetId: string, range: RangePos): void {
    const wb = this.wb
    const r = wb.clip(sheetId, range)
    wb.batch(() => {
      this.drop(sheetId)
      this.map.set(sheetKey(sheetId, 'range'), [wb.rowId(sheetId, r.r1)!, wb.colId(sheetId, r.c1)!, wb.rowId(sheetId, r.r2)!, wb.colId(sheetId, r.c2)!] satisfies StoredRange)
    })
  }

  /** Remove the filter; every row shows again. */
  remove(sheetId: string): void {
    if (this.map.has(sheetKey(sheetId, 'range'))) this.wb.batch(() => this.drop(sheetId))
  }

  /** Set one column's criterion, or with null (or an empty one) clear it. */
  setCriterion(sheetId: string, col: number, criterion: Criterion | null): void {
    const id = this.wb.colId(sheetId, col)
    if (id === undefined || !this.map.has(sheetKey(sheetId, 'range'))) return
    const k = sheetKey(sheetId, `c/${id}`)
    this.wb.batch(() => {
      if (criterion && isActive(criterion)) {
        const { hide, op, a, b } = criterion
        this.map.set(k, { ...(hide?.length ? { hide: [...hide].sort() } : {}), ...(op ? { op, ...(a !== undefined ? { a } : {}), ...(b !== undefined ? { b } : {}) } : {}) } satisfies Criterion)
      } else if (this.map.has(k)) this.map.delete(k)
    })
  }
}
