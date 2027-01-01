import type { Scalar } from './values'

/**
 * The contract between the collaborative model and whatever computes values.
 *
 * The model describes sheets positionally and asks for a recalculation; it
 * never looks inside. Two implementations exist: the TypeScript engine
 * (`@xyne-sheets/engine`) and the Rust engine compiled to WebAssembly
 * (`@xyne-sheets/engine-wasm`). Both must pass the same conformance suite.
 */
export interface CellInput {
  value?: Scalar
  /** Formula text without the leading "=". Takes precedence over `value`. */
  formula?: string
}

export interface CellAddress {
  sheet: string
  row: number
  col: number
}

export interface CalcEngine {
  /** True when serial dates count from 1904. */
  date1904: boolean
  /** Add a sheet, or rename an existing one. */
  setSheet(id: string, name: string): void
  removeSheet(id: string): void
  /** Drop every cell of a sheet (before reloading it). */
  clearSheet(id: string): void
  hasSheet(id: string): boolean
  /** Define, redefine or (with null) remove a defined name. */
  setName(name: string, formula: string | null): void
  /** Set or (with null) clear a cell. Takes effect at the next recalc. */
  setCell(sheetId: string, row: number, col: number, input: CellInput | null): void
  /**
   * Say that a row is hidden or shown again: by hand (`layer` 0) or by a filter (`layer` 1).
   * Only functions that ask about visibility care: SUBTOTAL leaves out filtered rows, and with
   * codes 101 to 111 rows hidden by hand as well. Takes effect at the next recalc, and is
   * forgotten when the sheet is cleared.
   */
  setRowHidden(sheetId: string, row: number, layer: 0 | 1, hidden: boolean): void
  /** Bring every value up to date; returns the cells whose value changed. */
  recalc(): CellAddress[]
  /** Value as of the last recalc. Must be cheap: the renderer calls it per visible cell per frame. */
  getValue(sheetId: string, row: number, col: number): Scalar
  /** Evaluate a one-off formula against the current state. */
  evaluate(sheetId: string, formula: string, row?: number, col?: number): Scalar
}
