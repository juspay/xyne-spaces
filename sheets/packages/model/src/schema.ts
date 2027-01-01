import { MAX_COLS, type Scalar } from '@xyne-sheets/core'
import type { StoredFormula } from './anchor'

/**
 * The shape of the shared document. This file is the only place that knows
 * how keys are spelled; everything else goes through these helpers.
 *
 * Every shared type is a top-level type of the Y.Doc. Top-level types always
 * merge, whereas a child map that two replicas each create lazily would have
 * one copy silently discarded. So each module owns one flat top-level map and
 * prefixes its keys with the sheet id.
 *
 *   xyne-sheets.order   Array<sheetId>
 *   xyne-sheets.sheets  Map<sheetId, Map{ name, rows: Array<rowId>, cols: Array<colId>, cells: Map<cellKey, StoredCell> }>
 *   xyne-sheets.meta    Map{ date1904 }
 *   xyne-sheets.<mod>   Map<`${sheetId}/...`, ...>      one per module (fmt, sizes, view, merges, names, pivots)
 */
export const KERNEL_TYPES = { sheets: 'xyne-sheets.sheets', order: 'xyne-sheets.order', meta: 'xyne-sheets.meta' } as const

/** What is stored for a cell: a literal or an anchored formula. */
export type StoredCell = { v: Scalar } | { f: StoredFormula }

/** Key of a cell within a sheet. Ids never contain ":", "/" or "|". */
export const cellKey = (rowId: string, colId: string): string => `${rowId}:${colId}`

export function splitCellKey(key: string): [rowId: string, colId: string] {
  const sep = key.indexOf(':')
  return [key.slice(0, sep), key.slice(sep + 1)]
}

/** Key of something that belongs to a sheet, in a module's flat map. */
export const sheetKey = (sheetId: string, rest: string): string => `${sheetId}/${rest}`

export function splitSheetKey(key: string): [sheetId: string, rest: string] {
  const sep = key.indexOf('/')
  return [key.slice(0, sep), key.slice(sep + 1)]
}

/** A position packed into one number, for maps keyed by where a cell currently is. */
export const posKey = (row: number, col: number): number => row * MAX_COLS + col
export const posRow = (pos: number): number => Math.floor(pos / MAX_COLS)
export const posCol = (pos: number): number => pos % MAX_COLS
