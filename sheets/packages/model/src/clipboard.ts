import { MAX_COLS, MAX_ROWS, shiftFormula, type CellStyle, type RangePos, type Scalar } from '@xyne-sheets/core'
import { Formatting } from './formatting'
import type { CellEdit, Workbook } from './workbook'

/** A copied block, positional and self-contained so it survives edits made before pasting. */
export interface ClipData {
  rows: number
  cols: number
  srcRow: number
  srcCol: number
  cells: { dr: number; dc: number; value?: Scalar; formula?: string; style?: CellStyle }[]
}

/** A cell edit that also replaces the cell's formatting. */
export interface StyledEdit extends CellEdit {
  style: CellStyle
}

/** Copy, paste and fill: moving blocks of content together with their formatting. */
export class Clipboard {
  private readonly fmt: Formatting

  constructor(private readonly wb: Workbook) {
    this.fmt = wb.use(Formatting)
  }

  copy(sheetId: string, range: RangePos): ClipData {
    const { r1, c1, r2, c2 } = this.wb.clip(sheetId, range)
    const data: ClipData = { rows: r2 - r1 + 1, cols: c2 - c1 + 1, srcRow: r1, srcCol: c1, cells: [] }
    for (let r = r1; r <= r2; r++)
      for (let c = c1; c <= c2; c++) {
        const content = this.wb.getContent(sheetId, r, c)
        // The cell's own formatting: what rules lay over it is not copied, the rules are.
        const style = this.fmt.baseStyle(sheetId, r, c)
        if (!content && !style) continue
        data.cells.push({ dr: r - r1, dc: c - c1, ...(content ?? {}), ...(style ? { style } : {}) })
      }
    return data
  }

  /** Write content and formatting together, as one undo step. */
  write(sheetId: string, edits: StyledEdit[]): void {
    this.wb.batch(() => {
      this.wb.setCells(sheetId, edits)
      for (const e of edits) this.fmt.write(sheetId, e.row, e.col, e.style, true)
    })
  }

  /**
   * Paste a copied block with its top-left at (row, col). Relative references
   * move with the block, as in Excel. If `fill` is larger than the block, the
   * block is tiled across it.
   */
  paste(sheetId: string, row: number, col: number, data: ClipData, fill?: RangePos): void {
    const rows = fill ? Math.max(data.rows, fill.r2 - fill.r1 + 1) : data.rows
    const cols = fill ? Math.max(data.cols, fill.c2 - fill.c1 + 1) : data.cols
    const byPos = new Map<number, ClipData['cells'][number]>()
    for (const c of data.cells) byPos.set(c.dr * data.cols + c.dc, c)
    const edits: StyledEdit[] = []
    for (let dr = 0; dr < rows; dr++)
      for (let dc = 0; dc < cols; dc++) {
        const src = byPos.get((dr % data.rows) * data.cols + (dc % data.cols))
        const r = row + dr
        const c = col + dc
        if (r >= MAX_ROWS || c >= MAX_COLS) continue
        if (!src) edits.push({ row: r, col: c, value: null, style: {} })
        else if (src.formula !== undefined) {
          const srcR = data.srcRow + (dr % data.rows)
          const srcC = data.srcCol + (dc % data.cols)
          edits.push({ row: r, col: c, formula: shiftFormula(src.formula, r - srcR, c - srcC), style: src.style ?? {} })
        } else edits.push({ row: r, col: c, value: src.value ?? null, style: src.style ?? {} })
      }
    this.write(sheetId, edits)
  }

  /**
   * Reorder the rows of a range by one of its columns. Numbers sort before
   * text, blanks go last either way, and relative references in moved
   * formulas travel with their row.
   */
  sort(sheetId: string, range: RangePos, keyCol: number, ascending = true): void {
    const r = this.wb.clip(sheetId, range)
    const data = this.copy(sheetId, r)
    const rank = (v: Scalar) => (v === null ? 4 : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : typeof v === 'boolean' ? 2 : 3)
    const order = Array.from({ length: data.rows }, (_, i) => i)
    const key = order.map((i) => this.wb.getValue(sheetId, r.r1 + i, keyCol))
    order.sort((a, b) => {
      const x = key[a]!
      const y = key[b]!
      if (x === null || y === null) return x === y ? a - b : x === null ? 1 : -1
      let d = rank(x) - rank(y)
      if (d === 0) d = typeof x === 'number' ? x - (y as number) : typeof x === 'string' ? x.toLowerCase().localeCompare((y as string).toLowerCase()) : Number(x) - Number(y)
      return (ascending ? d : -d) || a - b // stable: ties keep their original order
    })
    this.reorder(sheetId, r, data, order)
  }

  /** Rewrite the rows of a block: destination row i takes source row order[i]; rows past the end of `order` are emptied. */
  private reorder(sheetId: string, r: RangePos, data: ClipData, order: number[]): void {
    const byRow = new Map<number, ClipData['cells']>()
    for (const c of data.cells) byRow.set(c.dr, [...(byRow.get(c.dr) ?? []), c])
    const edits: StyledEdit[] = []
    for (let to = 0; to < data.rows; to++) {
      const from = order[to]
      const present = new Map((from === undefined ? [] : (byRow.get(from) ?? [])).map((c) => [c.dc, c]))
      for (let dc = 0; dc < data.cols; dc++) {
        const src = present.get(dc)
        const at = { row: r.r1 + to, col: r.c1 + dc }
        if (!src || from === undefined) edits.push({ ...at, value: null, style: {} })
        else if (src.formula !== undefined) edits.push({ ...at, formula: shiftFormula(src.formula, to - from, 0), style: src.style ?? {} })
        else edits.push({ ...at, value: src.value ?? null, style: src.style ?? {} })
      }
    }
    this.write(sheetId, edits)
  }

  /**
   * Remove rows of a range that repeat an earlier row (comparing what the
   * cells show, ignoring case), closing the gaps. Returns how many went.
   */
  removeDuplicates(sheetId: string, range: RangePos): number {
    const r = this.wb.clip(sheetId, range)
    const data = this.copy(sheetId, r)
    const seen = new Set<string>()
    const keep: number[] = []
    for (let i = 0; i < data.rows; i++) {
      const key: string[] = []
      for (let dc = 0; dc < data.cols; dc++) {
        const v = this.wb.getValue(sheetId, r.r1 + i, r.c1 + dc)
        key.push(v === null ? '' : typeof v === 'string' ? `s${v.trim().toLowerCase()}` : JSON.stringify(v))
      }
      const k = key.join('\u0000')
      if (seen.has(k)) continue
      seen.add(k)
      keep.push(i)
    }
    const removed = data.rows - keep.length
    if (removed > 0) this.reorder(sheetId, r, data, keep)
    return removed
  }

  /** Strip leading, trailing and repeated spaces from the text cells of a range. Returns how many changed. */
  trimWhitespace(sheetId: string, range: RangePos): number {
    const r = this.wb.clip(sheetId, range)
    const edits: CellEdit[] = []
    this.wb.forEachCell(sheetId, (row, col) => {
      if (row < r.r1 || row > r.r2 || col < r.c1 || col > r.c2 || this.wb.isDerived(sheetId, row, col)) return
      const content = this.wb.getContent(sheetId, row, col)
      if (!content || !('value' in content) || typeof content.value !== 'string') return
      const next = content.value.trim().replace(/ {2,}/g, ' ')
      if (next !== content.value) edits.push({ row, col, value: next })
    })
    if (edits.length) this.wb.setCells(sheetId, edits)
    return edits.length
  }
}
