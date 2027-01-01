import type { BorderEdge, CellStyle, RangePos } from '@xyne-sheets/core'
import { cellKey, sheetKey, splitCellKey, splitSheetKey } from './schema'
import type { Workbook } from './workbook'

export type StylePatch = Partial<Record<keyof CellStyle, unknown>>

/** Which edges of a range a border command draws. */
export type BorderChoice = 'all' | 'outer' | 'inner' | 'top' | 'bottom' | 'left' | 'right' | 'none'

/** Adds presentation to a cell on top of what is stored, e.g. a pivot table's header shading. */
export type StyleDecorator = (sheetId: string, row: number, col: number) => CellStyle | undefined

/**
 * Cell formatting.
 *
 * Storage: one entry per (cell, attribute) in `xyne-sheets.fmt`, keyed
 * `sheetId/rowId:colId|attribute`. Because each attribute is its own
 * register, one person bolding a cell while another colours it keeps both,
 * and neither disturbs the cell's content.
 */
export class Formatting {
  private readonly map
  /** sheetId -> cellKey -> style. Style objects are replaced, never mutated, so renderers can compare by identity. */
  private readonly cache = new Map<string, Map<string, CellStyle>>()
  private readonly decorators: StyleDecorator[] = []
  private readonly overlays: StyleDecorator[] = []

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<unknown>('xyne-sheets.fmt', {
      onChange: (keys) => {
        for (const k of keys) this.apply(k, this.map.get(k))
        return 'format'
      },
    })
    this.map.forEach((v, k) => this.apply(k, v))
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      const part = axis === 'rows' ? 0 : 1
      for (const [key, style] of this.cache.get(sheetId) ?? []) {
        if (doomed.has(splitCellKey(key)[part])) for (const prop of Object.keys(style)) this.map.delete(this.key(sheetId, key, prop))
      }
    })
    wb.hooks.removeSheet.add((sheetId) => {
      for (const [key, style] of this.cache.get(sheetId) ?? []) for (const prop of Object.keys(style)) this.map.delete(this.key(sheetId, key, prop))
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    // "12%" implies a percent format, but never overrides one the user chose.
    wb.hooks.input.add((sheetId, row, col, parsed) => {
      if (parsed.numFmt && !this.stored(sheetId, row, col)?.numFmt) this.write(sheetId, row, col, { numFmt: parsed.numFmt }, false)
    })
  }

  private key(sheetId: string, cell: string, prop: string): string {
    return sheetKey(sheetId, `${cell}|${prop}`)
  }

  private apply(k: string, value: unknown): void {
    const [sheetId, rest] = splitSheetKey(k)
    const bar = rest.lastIndexOf('|')
    const cell = rest.slice(0, bar)
    const prop = rest.slice(bar + 1)
    let sheet = this.cache.get(sheetId)
    if (!sheet) this.cache.set(sheetId, (sheet = new Map()))
    const next: Record<string, unknown> = { ...(sheet.get(cell) ?? {}) }
    if (value === undefined || value === null) delete next[prop]
    else next[prop] = value
    if (Object.keys(next).length === 0) sheet.delete(cell)
    else sheet.set(cell, next as CellStyle)
  }

  private stored(sheetId: string, row: number, col: number): CellStyle | undefined {
    const r = this.wb.rowId(sheetId, row)
    const c = this.wb.colId(sheetId, col)
    return r === undefined || c === undefined ? undefined : this.cache.get(sheetId)?.get(cellKey(r, c))
  }

  /**
   * Register a decorator: presentation that is computed rather than stored.
   * By default it sits under what the user set on the cell and is written to
   * files with it (the first decorator that answers wins). With `over`, it
   * wins over what the user set and is left out of files, because the rule
   * that produced it is saved instead.
   */
  decorate(fn: StyleDecorator, options: { over?: boolean } = {}): void {
    ;(options.over ? this.overlays : this.decorators).push(fn)
  }

  /** What the cell looks like on screen. */
  getStyle(sheetId: string, row: number, col: number): CellStyle | undefined {
    let style = this.baseStyle(sheetId, row, col)
    for (const fn of this.overlays) {
      const extra = fn(sheetId, row, col)
      if (extra) style = style ? { ...style, ...extra } : extra
    }
    return style
  }

  /** The cell's own formatting, without what rules lay over it. This is what files carry. */
  baseStyle(sheetId: string, row: number, col: number): CellStyle | undefined {
    const stored = this.stored(sheetId, row, col)
    for (const fn of this.decorators) {
      const extra = fn(sheetId, row, col)
      if (extra) return stored ? { ...extra, ...stored } : extra
    }
    return stored
  }

  /**
   * Write attributes of one cell. A value of null/false removes the attribute;
   * with `replace`, attributes not mentioned are removed too.
   */
  write(sheetId: string, row: number, col: number, style: StylePatch, replace: boolean): void {
    const r = this.wb.rowId(sheetId, row)
    const c = this.wb.colId(sheetId, col)
    if (r === undefined || c === undefined) return
    const cell = cellKey(r, c)
    this.wb.batch(() => {
      if (replace) {
        const current = this.cache.get(sheetId)?.get(cell)
        if (current) for (const prop of Object.keys(current)) if (!(prop in style)) this.map.delete(this.key(sheetId, cell, prop))
      }
      for (const [prop, v] of Object.entries(style)) {
        const k = this.key(sheetId, cell, prop)
        if (v === undefined || v === null || v === false) {
          if (this.map.has(k)) this.map.delete(k)
        } else if (this.map.get(k) !== v && JSON.stringify(this.map.get(k)) !== JSON.stringify(v)) this.map.set(k, v)
      }
    })
  }

  /** Set attributes over a range, as one undo step. */
  setStyle(sheetId: string, range: RangePos, patch: StylePatch): void {
    const { r1, c1, r2, c2 } = this.wb.clip(sheetId, range)
    this.wb.batch(() => {
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) this.write(sheetId, r, c, patch, false)
    })
  }

  /**
   * Draw borders on a range, as one undo step. Each cell stores its own four
   * edges, so "outer" touches only the rim and "none" clears every edge in
   * the range.
   */
  setBorders(sheetId: string, range: RangePos, which: BorderChoice, edge: BorderEdge = { style: 'thin' }): void {
    const { r1, c1, r2, c2 } = this.wb.clip(sheetId, range)
    this.wb.batch(() => {
      for (let r = r1; r <= r2; r++)
        for (let c = c1; c <= c2; c++) {
          const patch: StylePatch = {}
          if (which === 'none') Object.assign(patch, { borderTop: null, borderBottom: null, borderLeft: null, borderRight: null })
          else {
            const rim = { top: r === r1, bottom: r === r2, left: c === c1, right: c === c2 }
            const want = (side: 'top' | 'bottom' | 'left' | 'right') => which === 'all' || which === side && rim[side] || (which === 'outer' && rim[side]) || (which === 'inner' && !rim[side])
            if (want('top')) patch.borderTop = edge
            if (want('bottom')) patch.borderBottom = edge
            if (want('left')) patch.borderLeft = edge
            if (want('right')) patch.borderRight = edge
          }
          if (Object.keys(patch).length) this.write(sheetId, r, c, patch, false)
        }
    })
  }

  /** Remove all formatting in a range. */
  clear(sheetId: string, range: RangePos): void {
    const { r1, c1, r2, c2 } = this.wb.clip(sheetId, range)
    this.wb.batch(() => {
      // Walk the formatted cells rather than the range: a whole-column selection is mostly empty.
      for (const [cell, style] of [...(this.cache.get(sheetId) ?? [])]) {
        const [rid, cid] = splitCellKey(cell)
        const r = this.wb.rowIndex(sheetId, rid)
        const c = this.wb.colIndex(sheetId, cid)
        if (r === undefined || c === undefined || r < r1 || r > r2 || c < c1 || c > c2) continue
        for (const prop of Object.keys(style)) this.map.delete(this.key(sheetId, cell, prop))
      }
    })
  }

  /** Visit every formatted cell of a sheet (stored formatting only). */
  forEach(sheetId: string, cb: (row: number, col: number) => void): void {
    for (const cell of this.cache.get(sheetId)?.keys() ?? []) {
      const [rid, cid] = splitCellKey(cell)
      const r = this.wb.rowIndex(sheetId, rid)
      const c = this.wb.colIndex(sheetId, cid)
      if (r !== undefined && c !== undefined) cb(r, c)
    }
  }
}
