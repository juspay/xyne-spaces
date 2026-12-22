import { emptyWorkbook, type CellSnapshot, type CellStyle, type SheetSnapshot, type WorkbookSnapshot } from '@xyne-sheets/core'
import { Formatting } from './formatting'
import { Hidden, Merges, Sizes, View } from './layout'
import { Names } from './names'
import type { CellEdit, Workbook } from './workbook'

/**
 * Conversion between the collaborative workbook and the positional
 * interchange format that file codecs read and write. It only uses the
 * public API of the kernel and of each module, so no storage detail leaks.
 */

/**
 * How a feature module takes part in import and export without the snapshot
 * code knowing it exists. `save` returns plain JSON (positions, not ids) or
 * undefined when there is nothing to save; `load` receives it back along with
 * the ids of the sheets just created, in snapshot order.
 */
export interface SnapshotPart {
  key: string
  save(wb: Workbook): unknown | undefined
  load(wb: Workbook, data: unknown, sheetIds: string[]): void
}

/** The registry of snapshot parts for one workbook. */
export class SnapshotParts {
  readonly parts: SnapshotPart[] = []
  constructor(_wb: Workbook) {}
  add(part: SnapshotPart): void {
    this.parts.push(part)
  }
}

/**
 * Replace the workbook's contents with a snapshot (an imported file, or the
 * blank default). One transaction; undo history is cleared afterwards.
 */
export function loadSnapshot(wb: Workbook, snap: WorkbookSnapshot = emptyWorkbook()): void {
  const fmt = wb.use(Formatting)
  const sizes = wb.use(Sizes)
  const merges = wb.use(Merges)
  const view = wb.use(View)
  const names = wb.use(Names)
  const hidden = wb.use(Hidden)
  wb.batch(
    () => {
      wb.clear()
      wb.setDate1904(snap.date1904 === true)
      // Formulas may point at any sheet, so every sheet must exist before any formula is anchored.
      const ids = snap.sheets.map((sheet) => wb.addSheet(sheet.name, sheet.rowCount, sheet.colCount))
      snap.sheets.forEach((sheet, i) => {
        const id = ids[i]!
        const edits: CellEdit[] = []
        for (const c of sheet.cells) {
          if (c.formula !== undefined) edits.push({ row: c.row, col: c.col, formula: c.formula })
          else if (c.value !== undefined && c.value !== null) edits.push({ row: c.row, col: c.col, value: c.value })
        }
        wb.setCells(id, edits)
        for (const c of sheet.cells) {
          const style = c.style === undefined ? undefined : snap.styles[c.style]
          if (style) fmt.write(id, c.row, c.col, style, false)
        }
        for (const [i2, w] of Object.entries(sheet.colWidths ?? {})) sizes.setColWidth(id, +i2, w)
        for (const [i2, h] of Object.entries(sheet.rowHeights ?? {})) sizes.setRowHeight(id, +i2, h)
        for (const m of sheet.merges ?? []) merges.merge(id, m)
        for (const r of sheet.hiddenRows ?? []) hidden.set(id, 'rows', r, 1, true)
        for (const c of sheet.hiddenCols ?? []) hidden.set(id, 'cols', c, 1, true)
        if (sheet.frozenRows || sheet.frozenCols) view.setFrozen(id, sheet.frozenRows ?? 0, sheet.frozenCols ?? 0)
      })
      for (const n of snap.definedNames ?? []) {
        const home = (n.scope !== undefined && ids[snap.sheets.findIndex((s) => s.name === n.scope)]) || ids[0]
        if (home !== undefined) names.set(n.name, n.formula, home)
      }
      for (const part of wb.use(SnapshotParts).parts) {
        const data = snap.extras?.[part.key]
        if (data !== undefined) part.load(wb, data, ids)
      }
    },
    { undoable: false },
  )
  wb.undoManager.clear()
}

/**
 * Give a brand-new document its first sheet, if it has none.
 *
 * Every replica writes the same sheet id and the same row and column ids, so
 * when two people open a new document at the same moment their seeds merge
 * into one sheet instead of two: the sheet map resolves to a single winner
 * and duplicate ids in the order arrays are ignored on read.
 */
export function initBlank(wb: Workbook, rows = 1000, cols = 26): void {
  if (!wb.isEmpty) return
  wb.batch(() => wb.addSheet('Sheet1', rows, cols, { fixedId: 'sheet1' }), { undoable: false })
  wb.undoManager.clear()
}

/** Flatten the workbook to the positional interchange format, e.g. to export a file. */
export function toSnapshot(wb: Workbook): WorkbookSnapshot {
  const fmt = wb.use(Formatting)
  const sizes = wb.use(Sizes)
  const styles: CellStyle[] = []
  const styleIndex = new Map<CellStyle, number>()
  const styleByJson = new Map<string, number>()
  const intern = (style: CellStyle): number => {
    let i = styleIndex.get(style)
    if (i === undefined) {
      const json = JSON.stringify(Object.entries(style).sort(([a], [b]) => (a < b ? -1 : 1)))
      i = styleByJson.get(json)
      if (i === undefined) {
        i = styles.push(style) - 1
        styleByJson.set(json, i)
      }
      styleIndex.set(style, i)
    }
    return i
  }
  const sheets: SheetSnapshot[] = wb.sheetIds.map((id) => {
    const rowCount = wb.rowCount(id)
    const colCount = wb.colCount(id)
    const cells: CellSnapshot[] = []
    const seen = new Set<number>()
    const add = (row: number, col: number) => {
      const k = row * colCount + col
      if (seen.has(k)) return
      seen.add(k)
      const formula = wb.getFormula(id, row, col)
      // What an array formula filled in is not content of its own: the formula is saved, its output is not.
      const value = wb.isFilled(id, row, col) ? null : wb.getValue(id, row, col)
      const style = fmt.baseStyle(id, row, col)
      if (formula === undefined && value === null && !style) return
      cells.push({
        row,
        col,
        ...(value !== null ? { value } : {}),
        ...(formula !== undefined ? { formula } : {}),
        ...(style ? { style: intern(style) } : {}),
      })
    }
    wb.forEachCell(id, add)
    fmt.forEach(id, add)
    cells.sort((a, b) => a.row - b.row || a.col - b.col)
    const sheet: SheetSnapshot = { name: wb.sheetName(id)!, rowCount, colCount, cells }
    const colWidths: Record<number, number> = {}
    const rowHeights: Record<number, number> = {}
    sizes.forEach(id, 'cols', (i, v) => (colWidths[i] = v))
    sizes.forEach(id, 'rows', (i, v) => (rowHeights[i] = v))
    if (Object.keys(colWidths).length) sheet.colWidths = colWidths
    if (Object.keys(rowHeights).length) sheet.rowHeights = rowHeights
    const merges = wb.use(Merges).list(id)
    if (merges.length) sheet.merges = merges
    const frozen = wb.use(View).frozen(id)
    if (frozen.rows) sheet.frozenRows = frozen.rows
    if (frozen.cols) sheet.frozenCols = frozen.cols
    const hiddenRows = wb.use(Hidden).list(id, 'rows')
    const hiddenCols = wb.use(Hidden).list(id, 'cols')
    if (hiddenRows.length) sheet.hiddenRows = hiddenRows
    if (hiddenCols.length) sheet.hiddenCols = hiddenCols
    return sheet
  })
  const definedNames = wb.use(Names).list()
  const extras: Record<string, unknown> = {}
  for (const part of wb.use(SnapshotParts).parts) {
    const data = part.save(wb)
    if (data !== undefined) extras[part.key] = data
  }
  return {
    sheets,
    styles,
    ...(definedNames.length ? { definedNames } : {}),
    ...(wb.date1904 ? { date1904: true } : {}),
    ...(Object.keys(extras).length ? { extras } : {}),
  }
}
