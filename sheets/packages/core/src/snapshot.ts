import type { RangePos } from './address'
import type { Scalar } from './values'

/**
 * The interchange format: a positional, plain-JSON picture of a workbook.
 *
 * Importers (XLSX, CSV) produce it, exporters consume it, and the
 * collaborative model can be seeded from one or flattened into one. It is the
 * only contract between the file-format layer and the rest of the system, so
 * neither side needs to know how the other stores anything.
 */
export interface WorkbookSnapshot {
  sheets: SheetSnapshot[]
  /** Style table; cells point into it by index. Index 0 need not be default. */
  styles: CellStyle[]
  definedNames?: DefinedName[]
  /** True when serial dates count from 1904 (old Mac workbooks). */
  date1904?: boolean
  /**
   * Data that belongs to optional features (pivot definitions, notes, ...), keyed by feature.
   * Each feature defines and versions its own shape; a codec that does not know a key ignores it.
   */
  extras?: Record<string, unknown>
}

export interface SheetSnapshot {
  name: string
  /** Extent of the grid to materialise; at least the used range. */
  rowCount: number
  colCount: number
  /** Sparse; order is not significant. */
  cells: CellSnapshot[]
  /** Pixel sizes, keyed by zero-based index. Missing means default. */
  colWidths?: Record<number, number>
  rowHeights?: Record<number, number>
  hiddenRows?: number[]
  hiddenCols?: number[]
  merges?: RangePos[]
  frozenRows?: number
  frozenCols?: number
}

export interface CellSnapshot {
  row: number
  col: number
  /**
   * For a literal cell, its value. For a formula cell, the last computed
   * value if the source had one (a cache; consumers may ignore it).
   */
  value?: Scalar
  /** Formula text in A1 notation, without the leading "=". */
  formula?: string
  /** Index into WorkbookSnapshot.styles. */
  style?: number
}

export interface DefinedName {
  name: string
  /** Formula text without "=", usually a single reference. */
  formula: string
  /** Sheet name when the name is local to one sheet. */
  scope?: string
}

export type HAlign = 'left' | 'center' | 'right'
export type VAlign = 'top' | 'middle' | 'bottom'

export interface BorderEdge {
  style: 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double'
  color?: string
}

/**
 * Presentation attributes of a cell. Every field is optional and independent,
 * which is what lets two people format the same cell concurrently without one
 * overwriting the other: the collaborative model merges per attribute.
 */
export interface CellStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  fontSize?: number
  fontFamily?: string
  /** CSS hex colour, "#RRGGBB". */
  color?: string
  fill?: string
  align?: HAlign
  valign?: VAlign
  wrap?: boolean
  /** Excel number-format code, e.g. "0.00%" or "yyyy-mm-dd". */
  numFmt?: string
  borderTop?: BorderEdge
  borderRight?: BorderEdge
  borderBottom?: BorderEdge
  borderLeft?: BorderEdge
}

export const DEFAULT_COL_WIDTH = 100
export const DEFAULT_ROW_HEIGHT = 24

export function emptyWorkbook(sheetName = 'Sheet1', rowCount = 1000, colCount = 26): WorkbookSnapshot {
  return { sheets: [{ name: sheetName, rowCount, colCount, cells: [] }], styles: [] }
}

/**
 * A file format, as the rest of the system sees it: bytes in, snapshot out,
 * and back. Implement this to add or replace a format; nothing else changes.
 */
export interface FileCodec {
  /** Lower-case extensions with the dot, e.g. [".xlsx"]. The first is used for exports. */
  extensions: string[]
  mime: string
  read?(bytes: Uint8Array, fileName: string): WorkbookSnapshot
  write?(snapshot: WorkbookSnapshot): Uint8Array
}

/** The native format: the snapshot itself as JSON. Lossless, including every feature's extras. */
export const jsonCodec: FileCodec = {
  extensions: ['.json'],
  mime: 'application/json',
  read(bytes) {
    const snap = JSON.parse(new TextDecoder().decode(bytes)) as WorkbookSnapshot
    if (!snap || !Array.isArray(snap.sheets) || !Array.isArray(snap.styles)) throw new Error('not a workbook file')
    return snap
  },
  write: (snapshot) => new TextEncoder().encode(JSON.stringify(snapshot)),
}
