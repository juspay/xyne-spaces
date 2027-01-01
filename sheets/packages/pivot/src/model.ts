import { MAX_COLS, MAX_ROWS, normRange, scalarEquals, type CellAddress, type CellStyle, type RangePos, type Scalar } from '@xyne-sheets/core'
import { Formatting, SnapshotParts, posCol, posKey, posRow, type Workbook } from '@xyne-sheets/model'
import { computePivot, distinctValues, type Aggregation, type PivotSpec } from './compute'

/**
 * Pivot tables in a workbook.
 *
 * Storage: `xyne-sheets.pivots`, pivot id -> definition. Like formulas, a
 * definition holds only ids (source corners, anchor cell, field columns), so
 * it survives inserted rows, moved columns and renamed sheets. The output is
 * never stored: each replica computes it and lays it over the grid as derived
 * cells, which formulas can read.
 */
interface StoredPivot {
  sheet: string
  at: [rowId: string, colId: string]
  src: { s: string; a: [string, string]; b: [string, string] }
  /** Fields are column ids of the source range. */
  rows: string[]
  cols: string[]
  values: { f: string; agg: Aggregation }[]
  filters: { f: string; x: string[] }[]
  totals: boolean
}

export interface PivotField {
  id: string
  name: string
}

/** A pivot table resolved against the grid as it is now. */
export interface PivotInfo {
  id: string
  sheetId: string
  anchor: { row: number; col: number }
  source: { sheetId: string; range: RangePos } | null
  fields: PivotField[]
  rows: string[]
  cols: string[]
  values: { field: string; agg: Aggregation }[]
  filters: { field: string; exclude: string[] }[]
  totals: boolean
}

export type PivotPatch = Partial<Pick<PivotInfo, 'rows' | 'cols' | 'values' | 'filters' | 'totals'>>

/** A pivot as written to files: positions and column offsets instead of ids. */
interface SavedPivot {
  sheet: number
  anchor: { row: number; col: number }
  source: { sheet: number; range: RangePos }
  rows: number[]
  cols: number[]
  values: { field: number; agg: Aggregation }[]
  filters: { field: number; exclude: string[] }[]
  totals: boolean
}

interface State {
  sheetId: string
  /** Output currently claimed in the workbook, by position. */
  applied: Map<number, Scalar>
  headers: Set<number>
}

const OWNER = 'pivot:'
const HEADER_STYLE: CellStyle = { bold: true, fill: '#eef1f5' }

export class Pivots {
  private readonly map
  private state = new Map<string, State>()

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<StoredPivot>('xyne-sheets.pivots', {
      onChange: (_keys, { rebuilt }) => {
        // After a reload every pivot was recomputed already.
        if (!rebuilt) this.refresh(null)
        return 'cells'
      },
    })
    // A reload empties the engine, so nothing of ours is in it any more.
    wb.hooks.load.add(() => this.state.clear())
    wb.hooks.recalc.add((changed) => this.refresh(changed))
    wb.hooks.removeSheet.add((sheetId) => {
      this.map.forEach((def, id) => {
        if (def.sheet === sheetId) this.map.delete(id)
      })
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(Formatting).decorate((sheetId, row, col) => {
      const owner = wb.derivedOwner(sheetId, row, col)
      return owner?.startsWith(OWNER) && this.state.get(owner.slice(OWNER.length))?.headers.has(posKey(row, col)) ? HEADER_STYLE : undefined
    })
    wb.use(SnapshotParts).add({
      key: 'pivots',
      save: () => {
        const sheets = wb.sheetIds
        const saved = this.list().flatMap((p) => {
          if (!p.source) return []
          const src = p.source
          const offset = (id: string) => (wb.colIndex(src.sheetId, id) ?? -1) - src.range.c1
          return [
            {
              sheet: sheets.indexOf(p.sheetId),
              anchor: p.anchor,
              source: { sheet: sheets.indexOf(src.sheetId), range: src.range },
              rows: p.rows.map(offset),
              cols: p.cols.map(offset),
              values: p.values.map((v) => ({ field: offset(v.field), agg: v.agg })),
              filters: p.filters.map((f) => ({ field: offset(f.field), exclude: f.exclude })),
              totals: p.totals,
            },
          ]
        })
        return saved.length ? saved : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const p of data as SavedPivot[]) {
          const dest = sheetIds[p.sheet]
          const src = sheetIds[p.source.sheet]
          if (dest === undefined || src === undefined) continue
          const field = (offset: number) => wb.colId(src, p.source.range.c1 + offset)
          const ids = (offsets: number[]) => offsets.map(field).filter((x): x is string => x !== undefined)
          this.add(dest, p.anchor.row, p.anchor.col, src, p.source.range, {
            rows: ids(p.rows),
            cols: ids(p.cols),
            values: p.values.flatMap((v) => (field(v.field) ? [{ field: field(v.field)!, agg: v.agg }] : [])),
            filters: p.filters.flatMap((f) => (field(f.field) ? [{ field: field(f.field)!, exclude: f.exclude }] : [])),
            totals: p.totals,
          })
        }
      },
    })
    if (this.map.size > 0) this.refresh(null)
  }

  private resolve(def: StoredPivot) {
    const wb = this.wb
    const row = wb.rowIndex(def.sheet, def.at[0])
    const col = wb.colIndex(def.sheet, def.at[1])
    if (row === undefined || col === undefined) return null
    const s = def.src.s
    const r1 = wb.rowIndex(s, def.src.a[0])
    const c1 = wb.colIndex(s, def.src.a[1])
    const r2 = wb.rowIndex(s, def.src.b[0])
    const c2 = wb.colIndex(s, def.src.b[1])
    const source = r1 !== undefined && c1 !== undefined && r2 !== undefined && c2 !== undefined ? { sheetId: s, range: normRange(r1, c1, r2, c2) } : null
    return { row, col, source }
  }

  private data(source: { sheetId: string; range: RangePos }): Scalar[][] {
    const { r1, c1, r2, c2 } = source.range
    const data: Scalar[][] = []
    for (let r = r1; r <= r2; r++) {
      const line: Scalar[] = []
      for (let c = c1; c <= c2; c++) line.push(this.wb.getValue(source.sheetId, r, c))
      data.push(line)
    }
    return data
  }

  private spec(def: StoredPivot, source: { sheetId: string; range: RangePos }): PivotSpec {
    // Field ids are column ids; a field whose column left the source range is dropped.
    const index = (id: string): number | undefined => {
      const c = this.wb.colIndex(source.sheetId, id)
      return c === undefined || c < source.range.c1 || c > source.range.c2 ? undefined : c - source.range.c1
    }
    const keep = (ids: string[]) => ids.map(index).filter((i): i is number => i !== undefined)
    return {
      rows: keep(def.rows),
      cols: keep(def.cols),
      values: def.values.flatMap((v) => (index(v.f) === undefined ? [] : [{ field: index(v.f)!, agg: v.agg }])),
      filters: def.filters.flatMap((f) => (index(f.f) === undefined ? [] : [{ field: index(f.f)!, exclude: f.x }])),
      totals: def.totals,
    }
  }

  /**
   * Recompute pivot tables and claim their output cells. `changed` limits the
   * work to pivots whose source was touched; null recomputes all.
   * Returns the additional cells that changed as a result.
   */
  private refresh(changed: CellAddress[] | null): CellAddress[] {
    if (this.map.size === 0 && this.state.size === 0) return []
    const wb = this.wb
    const out: CellAddress[] = []
    // A pivot may read cells that depend on another pivot, so iterate to a fixed point (bounded).
    for (let pass = 0; pass < 4; pass++) {
      let touched = false
      const release = (id: string, state: State, keep: Set<number> | null) => {
        for (const pos of [...state.applied.keys()]) {
          if (keep?.has(pos)) continue
          state.applied.delete(pos)
          state.headers.delete(pos)
          touched = true
          wb.release(state.sheetId, posRow(pos), posCol(pos), OWNER + id)
        }
      }
      for (const [id, state] of [...this.state]) {
        const def = this.map.get(id)
        if (!def || def.sheet !== state.sheetId || !wb.hasSheet(state.sheetId)) {
          release(id, state, null)
          this.state.delete(id)
        }
      }
      this.map.forEach((def, id) => {
        const at = wb.hasSheet(def.sheet) ? this.resolve(def) : null
        let state = this.state.get(id)
        if (!at) {
          if (state) (release(id, state, null), this.state.delete(id))
          return
        }
        if (state && changed !== null) {
          const src = at.source
          if (!src || !changed.some((c) => c.sheet === src.sheetId && c.row >= src.range.r1 && c.row <= src.range.r2 && c.col >= src.range.c1 && c.col <= src.range.c2)) return
        }
        const result = at.source ? computePivot(this.data(at.source), this.spec(def, at.source)) : { cells: [[{ error: '#REF!' as const }]], headerRows: 0, headerCols: 0 }
        if (!state) this.state.set(id, (state = { sheetId: def.sheet, applied: new Map(), headers: new Set() }))
        const keep = new Set<number>()
        result.cells.forEach((line, dr) =>
          line.forEach((value, dc) => {
            const row = at.row + dr
            const col = at.col + dc
            if (row >= MAX_ROWS || col >= MAX_COLS) return
            const pos = posKey(row, col)
            keep.add(pos)
            if (dr < result.headerRows || dc < result.headerCols) state!.headers.add(pos)
            else state!.headers.delete(pos)
            if (state!.applied.has(pos) && scalarEquals(state!.applied.get(pos)!, value)) return
            state!.applied.set(pos, value)
            wb.claim(def.sheet, row, col, OWNER + id, value)
            touched = true
          }),
        )
        release(id, state, keep)
      })
      if (!touched) break
      changed = wb.engine.recalc()
      for (const c of changed) out.push(c)
    }
    return out
  }

  /** The pivot table drawn at this cell, if any. */
  at(sheetId: string, row: number, col: number): string | undefined {
    const owner = this.wb.derivedOwner(sheetId, row, col)
    return owner?.startsWith(OWNER) ? owner.slice(OWNER.length) : undefined
  }

  get(id: string): PivotInfo | undefined {
    const def = this.map.get(id)
    const at = def && this.wb.hasSheet(def.sheet) ? this.resolve(def) : null
    if (!def || !at) return undefined
    const fields: PivotField[] = []
    if (at.source) {
      const { sheetId, range } = at.source
      for (let c = range.c1; c <= range.c2; c++) {
        const h = this.wb.getValue(sheetId, range.r1, c)
        fields.push({ id: this.wb.colId(sheetId, c)!, name: h === null ? `Column ${c - range.c1 + 1}` : typeof h === 'object' ? h.error : String(h) })
      }
    }
    return {
      id,
      sheetId: def.sheet,
      anchor: { row: at.row, col: at.col },
      source: at.source,
      fields,
      rows: def.rows,
      cols: def.cols,
      values: def.values.map((v) => ({ field: v.f, agg: v.agg })),
      filters: def.filters.map((f) => ({ field: f.f, exclude: f.x })),
      totals: def.totals,
    }
  }

  list(): PivotInfo[] {
    return [...this.map.keys()].map((id) => this.get(id)).filter((p): p is PivotInfo => p !== undefined)
  }

  /** Distinct values of one source field, for a filter checklist. */
  fieldValues(id: string, fieldId: string): { key: string; value: Scalar }[] {
    const def = this.map.get(id)
    const at = def && this.resolve(def)
    if (!at?.source) return []
    const c = this.wb.colIndex(at.source.sheetId, fieldId)
    return c === undefined ? [] : distinctValues(this.data(at.source), c - at.source.range.c1)
  }

  /** Create a pivot table over `source` (first row = headers), drawn with its top-left at (row, col). */
  add(sheetId: string, row: number, col: number, sourceSheetId: string, source: RangePos, spec: PivotPatch = {}): string {
    const wb = this.wb
    const id = wb.newId()
    wb.batch(() => {
      wb.ensureSize(sheetId, row + 1, col + 1)
      const r = wb.clip(sourceSheetId, source)
      this.map.set(id, {
        sheet: sheetId,
        at: [wb.rowId(sheetId, row)!, wb.colId(sheetId, col)!],
        src: { s: sourceSheetId, a: [wb.rowId(sourceSheetId, r.r1)!, wb.colId(sourceSheetId, r.c1)!], b: [wb.rowId(sourceSheetId, r.r2)!, wb.colId(sourceSheetId, r.c2)!] },
        rows: spec.rows ?? [],
        cols: spec.cols ?? [],
        values: (spec.values ?? []).map((v) => ({ f: v.field, agg: v.agg })),
        filters: (spec.filters ?? []).map((f) => ({ f: f.field, x: f.exclude })),
        totals: spec.totals ?? true,
      })
    })
    return id
  }

  update(id: string, patch: PivotPatch): void {
    const def = this.map.get(id)
    if (!def) return
    this.wb.batch(() =>
      this.map.set(id, {
        ...def,
        ...(patch.rows ? { rows: patch.rows } : {}),
        ...(patch.cols ? { cols: patch.cols } : {}),
        ...(patch.values ? { values: patch.values.map((v) => ({ f: v.field, agg: v.agg })) } : {}),
        ...(patch.filters ? { filters: patch.filters.map((f) => ({ f: f.field, x: f.exclude })) } : {}),
        ...(patch.totals !== undefined ? { totals: patch.totals } : {}),
      }),
    )
  }

  remove(id: string): void {
    if (this.map.has(id)) this.wb.batch(() => this.map.delete(id))
  }
}
