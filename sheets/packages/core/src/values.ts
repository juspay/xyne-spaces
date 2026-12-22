/**
 * The value domain shared by every layer: what a cell can hold and what a
 * formula can produce. Everything here is plain JSON so the same shapes can be
 * stored in a CRDT, posted to a worker, or written to a file.
 */

export type ErrorCode =
  | '#NULL!'
  | '#DIV/0!'
  | '#VALUE!'
  | '#REF!'
  | '#NAME?'
  | '#NUM!'
  | '#N/A'
  | '#CYCLE!'
  | '#SPILL!'
  | '#ERROR!'

export const ERROR_CODES: readonly ErrorCode[] = [
  '#NULL!',
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#NUM!',
  '#N/A',
  '#CYCLE!',
  '#SPILL!',
  '#ERROR!',
]

export interface CellError {
  readonly error: ErrorCode
  /** Human-readable detail for tooltips; never used for equality. */
  readonly message?: string
}

/** A single cell value. `null` is the empty cell. */
export type Scalar = number | string | boolean | null | CellError

export function err(error: ErrorCode, message?: string): CellError {
  return message === undefined ? { error } : { error, message }
}

export function isError(v: unknown): v is CellError {
  return typeof v === 'object' && v !== null && typeof (v as CellError).error === 'string'
}

export function scalarEquals(a: Scalar, b: Scalar): boolean {
  if (isError(a) || isError(b)) return isError(a) && isError(b) && a.error === b.error
  return a === b || (typeof a === 'number' && typeof b === 'number' && isNaN(a) && isNaN(b))
}

/** Limits of the grid, matching Excel so imported references stay valid. */
export const MAX_ROWS = 1_048_576
export const MAX_COLS = 16_384
