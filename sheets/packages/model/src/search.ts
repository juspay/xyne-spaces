import { formatValue, type Scalar } from '@xyne-sheets/core'
import { Formatting } from './formatting'
import type { CellEdit, Rejection, Workbook } from './workbook'

/**
 * Find and replace: commands over the workbook's public API. Nothing is
 * stored; a search is a walk over the cells that hold something.
 */
export interface FindOptions {
  matchCase?: boolean
  /** The whole cell must equal the query, not just contain it. */
  wholeCell?: boolean
  /** Look inside formulas (their text) instead of at what they display. */
  formulas?: boolean
}

export interface FindMatch {
  sheetId: string
  row: number
  col: number
}

function matcher(query: string, o: FindOptions): (text: string) => boolean {
  const q = o.matchCase ? query : query.toLowerCase()
  return (text) => {
    const t = o.matchCase ? text : text.toLowerCase()
    return o.wholeCell ? t === q : t.includes(q)
  }
}

/** The text a search sees in a cell: what is displayed, or with `formulas` what was typed. */
function searchText(wb: Workbook, sheetId: string, row: number, col: number, o: FindOptions): string {
  if (o.formulas) return wb.getInput(sheetId, row, col)
  const v: Scalar = wb.getValue(sheetId, row, col)
  return formatValue(v, wb.use(Formatting).baseStyle(sheetId, row, col)?.numFmt, { date1904: wb.date1904 })
}

/** Every cell of a sheet that matches, in reading order. */
export function findCells(wb: Workbook, sheetId: string, query: string, options: FindOptions = {}): FindMatch[] {
  if (query === '' || !wb.hasSheet(sheetId)) return []
  const test = matcher(query, options)
  const out: FindMatch[] = []
  wb.forEachCell(sheetId, (row, col) => {
    if (test(searchText(wb, sheetId, row, col, options))) out.push({ sheetId, row, col })
  })
  return out.sort((a, b) => a.row - b.row || a.col - b.col)
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Replace in the given cells, as one undo step. A cell is rewritten from what
 * was typed into it, so a formula is only touched when `formulas` is set, and
 * computed cells are skipped. Returns how many cells changed and the edits a
 * guard refused.
 */
export function replaceCells(wb: Workbook, matches: FindMatch[], query: string, replacement: string, options: FindOptions = {}): { changed: number; refused: Rejection[] } {
  if (query === '') return { changed: 0, refused: [] }
  const re = new RegExp(escapeRegExp(query), options.matchCase ? 'g' : 'gi')
  const bySheet = new Map<string, CellEdit[]>()
  for (const m of matches) {
    if (wb.isDerived(m.sheetId, m.row, m.col)) continue
    const input = wb.getInput(m.sheetId, m.row, m.col)
    if (input.startsWith('=') && !options.formulas) continue
    const next = options.wholeCell ? replacement : input.replace(re, () => replacement)
    if (next === input) continue
    bySheet.set(m.sheetId, [...(bySheet.get(m.sheetId) ?? []), { row: m.row, col: m.col, input: next }])
  }
  let changed = 0
  const refused: Rejection[] = []
  wb.batch(() => {
    for (const [sheetId, edits] of bySheet) {
      const r = wb.setCells(sheetId, edits)
      refused.push(...r)
      changed += edits.length - r.length
    }
  })
  return { changed, refused }
}
