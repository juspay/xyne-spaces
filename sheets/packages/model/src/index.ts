// Kernel
export { Workbook, type Axis, type CellEdit, type ChangeEvent, type ChangeKind, type ModuleClass, type Rejection } from './workbook'
export { anchorFormula, renderFormula, type AxisLookup, type StoredFormula, type StoredRef, type StoredEnd } from './anchor'
export { cellKey, posCol, posKey, posRow, sheetKey, splitCellKey, splitSheetKey, type StoredCell } from './schema'
export { nextSurvivor, shrinkSpan } from './span'
// Modules: each owns one shared map and is obtained with workbook.use(Module)
export { Formatting, type BorderChoice, type StyleDecorator, type StylePatch } from './formatting'
export { Hidden, Merges, Sizes, View, type SizeOverride } from './layout'
export { Names } from './names'
export { Clipboard, type ClipData, type StyledEdit } from './clipboard'
export { findCells, replaceCells, type FindMatch, type FindOptions } from './search'
// Composition
export { SnapshotParts, initBlank, loadSnapshot, toSnapshot, type SnapshotPart } from './snapshot'
export { Presence, type AwarenessLike, type Peer, type PresenceUser } from './presence'
