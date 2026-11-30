import { SnapshotParts, cellKey, sheetKey, splitCellKey, splitSheetKey, type Workbook } from '@xyne-sheets/model'

/**
 * Cell notes (Excel's "comments"): a piece of text attached to a cell.
 *
 * Storage: `xyne-sheets.notes`, keyed `sheetId/rowId:colId` -> text. Keyed by id,
 * so a note stays on its cell when rows or columns are inserted around it.
 *
 * This whole feature lives in this package: nothing in the kernel, the shell
 * or any other feature mentions notes.
 */
export class Notes {
  private readonly map

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<string>('xyne-sheets.notes', { onChange: () => 'format' })
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      const part = axis === 'rows' ? 0 : 1
      for (const k of [...this.map.keys()]) {
        const [sheet, cell] = splitSheetKey(k)
        if (sheet === sheetId && doomed.has(splitCellKey(cell)[part])) this.map.delete(k)
      }
    })
    wb.hooks.removeSheet.add((sheetId) => {
      for (const k of [...this.map.keys()]) if (splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(SnapshotParts).add({
      key: 'notes',
      save: () => {
        const out = this.all().map((n) => ({ sheet: wb.sheetIds.indexOf(n.sheetId), row: n.row, col: n.col, text: n.text }))
        return out.length ? out : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const n of data as { sheet: number; row: number; col: number; text: string }[]) {
          const id = sheetIds[n.sheet]
          if (id !== undefined) this.set(id, n.row, n.col, n.text)
        }
      },
    })
  }

  private key(sheetId: string, row: number, col: number): string | undefined {
    const r = this.wb.rowId(sheetId, row)
    const c = this.wb.colId(sheetId, col)
    return r === undefined || c === undefined ? undefined : sheetKey(sheetId, cellKey(r, c))
  }

  get(sheetId: string, row: number, col: number): string | undefined {
    const k = this.key(sheetId, row, col)
    return k === undefined ? undefined : this.map.get(k)
  }

  /** Attach a note, or with null remove it. */
  set(sheetId: string, row: number, col: number, text: string | null): void {
    const k = this.key(sheetId, row, col)
    if (k === undefined) return
    this.wb.batch(() => {
      if (text === null) this.map.delete(k)
      else this.map.set(k, text)
    })
  }

  /** Every note, at the position its cell has now. */
  all(): { sheetId: string; row: number; col: number; text: string }[] {
    const out: { sheetId: string; row: number; col: number; text: string }[] = []
    this.map.forEach((text, k) => {
      const [sheetId, cell] = splitSheetKey(k)
      const [r, c] = splitCellKey(cell)
      const row = this.wb.rowIndex(sheetId, r)
      const col = this.wb.colIndex(sheetId, c)
      if (row !== undefined && col !== undefined) out.push({ sheetId, row, col, text })
    })
    return out
  }
}
