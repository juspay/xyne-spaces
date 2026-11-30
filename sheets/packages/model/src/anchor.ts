import { formatRef, tokenize, type RefPoint, type Token } from '@xyne-sheets/core'

/**
 * Formulas as they are stored in the shared document.
 *
 * "=SUM(A1:A3)" is a statement about positions, and positions are exactly what
 * concurrent edits disagree on: if I insert a row above while you type that
 * formula, your A1 and mine are different cells. So the document never stores
 * A1 text. Each reference is anchored to the stable ids of the rows, columns
 * and sheet it points at, and A1 text is rendered locally from wherever those
 * ids currently sit. Inserting, deleting or renaming then needs no formula
 * rewriting at all - on any replica.
 */

/**
 * One end of a reference: [row, column, flags].
 *  - string: stable id of the row/column
 *  - number: a plain zero-based index, used only when the reference points
 *            beyond the materialised grid (no id exists there yet)
 *  - null:   the whole axis (the row part of "A:A")
 * flags: bit 0 = row is absolute ($), bit 1 = column is absolute.
 */
export type StoredEnd = [row: string | number | null, col: string | number | null, flags: number]

export interface StoredRef {
  /** Sheet id, present only when the author qualified the reference. */
  s?: string
  a: StoredEnd
  b?: StoredEnd
}

export interface StoredFormula {
  /** Formula text split around its references: strings are literal, numbers index `r`. */
  p: (string | number)[]
  r: StoredRef[]
}

/** How the anchoring code sees the grid; implemented by the workbook. */
export interface AxisLookup {
  sheetIdByName(name: string): string | undefined
  sheetName(sheetId: string): string | undefined
  rowId(sheetId: string, index: number): string | undefined
  colId(sheetId: string, index: number): string | undefined
  rowIndex(sheetId: string, id: string): number | undefined
  colIndex(sheetId: string, id: string): number | undefined
}

function anchorEnd(p: RefPoint, sheetId: string, grid: AxisLookup): StoredEnd {
  return [
    p.row === null ? null : (grid.rowId(sheetId, p.row) ?? p.row),
    p.col === null ? null : (grid.colId(sheetId, p.col) ?? p.col),
    (p.rowAbs ? 1 : 0) | (p.colAbs ? 2 : 0),
  ]
}

/** A1 text (no leading "=") -> stored form, resolved against the grid as it is now. */
export function anchorFormula(text: string, homeSheetId: string, grid: AxisLookup): StoredFormula {
  let tokens: Token[]
  try {
    tokens = tokenize(text)
  } catch {
    return { p: [text], r: [] } // unparseable text is kept verbatim; the engine reports the error
  }
  const p: (string | number)[] = []
  const r: StoredRef[] = []
  let last = 0
  for (const t of tokens) {
    if (t.type !== 'ref') continue
    const target = t.sheet === undefined ? homeSheetId : grid.sheetIdByName(t.sheet)
    if (target === undefined) continue // unknown sheet: leave as text so it can resolve if the sheet appears
    if (t.start > last) p.push(text.slice(last, t.start))
    const ref: StoredRef = { a: anchorEnd(t.a, target, grid) }
    if (t.b) ref.b = anchorEnd(t.b, target, grid)
    if (t.sheet !== undefined) ref.s = target
    p.push(r.length)
    r.push(ref)
    last = t.end
  }
  if (last < text.length) p.push(text.slice(last))
  return { p, r }
}

function renderEnd(e: StoredEnd, sheetId: string, grid: AxisLookup): RefPoint | null {
  const [rk, ck, flags] = e
  const row = typeof rk === 'string' ? grid.rowIndex(sheetId, rk) : rk
  const col = typeof ck === 'string' ? grid.colIndex(sheetId, ck) : ck
  if (row === undefined || col === undefined) return null // the row or column was deleted
  return { row, col, rowAbs: (flags & 1) !== 0, colAbs: (flags & 2) !== 0 }
}

/** Stored form -> A1 text for the grid as it is now. Dangling references render as #REF!. */
export function renderFormula(f: StoredFormula, homeSheetId: string, grid: AxisLookup): string {
  let out = ''
  for (const part of f.p) {
    if (typeof part === 'string') {
      out += part
      continue
    }
    const ref = f.r[part]
    if (!ref) {
      out += '#REF!'
      continue
    }
    const sheetId = ref.s ?? homeSheetId
    const sheet = ref.s === undefined ? undefined : grid.sheetName(ref.s)
    const a = renderEnd(ref.a, sheetId, grid)
    const b = ref.b ? renderEnd(ref.b, sheetId, grid) : undefined
    if (!a || b === null || (ref.s !== undefined && sheet === undefined)) {
      out += '#REF!'
      continue
    }
    out += formatRef({ a, ...(b ? { b } : {}), ...(sheet !== undefined ? { sheet } : {}) })
  }
  return out
}
