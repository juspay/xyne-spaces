import * as Y from 'yjs'
import { MAX_COLS, MAX_ROWS, parseInput, valueToInput, type CalcEngine, type CellAddress, type ParsedInput, type RangePos, type Scalar } from '@xyne-sheets/core'
import { anchorFormula, renderFormula, type AxisLookup, type StoredEnd, type StoredFormula } from './anchor'
import { KERNEL_TYPES, cellKey, posCol, posKey, posRow, splitCellKey, type StoredCell } from './schema'

/**
 * The workbook kernel: a Yjs document, the things derived from it, and the
 * hooks that feature modules attach to.
 *
 *   shared (in the Y.Doc)                 local (rebuilt on every replica)
 *   ---------------------                 -------------------------------
 *   sheet order, row / column order       id -> index maps
 *   cell content keyed by rowId:colId     positional engine + computed values
 *
 * The kernel knows about sheets, rows, columns, cell content and
 * recalculation - nothing else. Every other capability is a module: it owns
 * its own shared map, its commands and its derived state, attaches through
 * the hooks below, and is obtained with `workbook.use(Module)`.
 */

export type ChangeKind = 'cells' | 'format' | 'layout' | 'structure'

export interface ChangeEvent {
  kind: ChangeKind
  /** True when the change was made through this Workbook instance. */
  local: boolean
  /** For kind "cells": the cells whose value changed, when known. */
  cells?: CellAddress[]
}

export interface CellEdit {
  row: number
  col: number
  /** Raw text as typed ("=A1+1", "12%", "hello"). */
  input?: string
  /** Or an explicit value / formula, bypassing type inference. */
  value?: Scalar
  formula?: string
}

/** An edit a guard refused, and why. */
export interface Rejection {
  row: number
  col: number
  reason: string
}

export type Axis = 'rows' | 'cols'

interface SheetState {
  id: string
  map: Y.Map<unknown>
  rowIds: string[]
  colIds: string[]
  rowIndex: Map<string, number>
  colIndex: Map<string, number>
  /** Cells whose value a module computes rather than the user: position -> owner. */
  derived: Map<number, string>
  /** Positions the engine filled in from an array formula in another cell: a value, but nothing stored. */
  filled: Set<number>
  /** Unique display name (shared names can collide after concurrent renames). */
  name: string
}

interface SharedEntry {
  map: Y.Map<unknown>
  structural: boolean
  onChange: ((keys: Set<string>, info: { rebuilt: boolean }) => ChangeKind | void) | undefined
  observer: (e: Y.YMapEvent<unknown>) => void
  changed: Set<string> | null
}

/** A feature module: constructed once per workbook, on first `use`. */
export type ModuleClass<T> = new (wb: Workbook) => T

export class Workbook implements AxisLookup {
  readonly doc: Y.Doc
  /** Computes values. Any CalcEngine: the TypeScript one, or the Rust/WebAssembly one. */
  readonly engine: CalcEngine
  readonly undoManager: Y.UndoManager

  /** Extension points for modules. Callbacks run synchronously, in registration order. */
  readonly hooks = {
    /** The engine was just reloaded from the document; runs before it recalculates. */
    load: new Set<() => void>(),
    /** After a recalculation (`changed` is null when everything was recalculated). Returns further changed cells. */
    recalc: new Set<(changed: CellAddress[] | null) => CellAddress[]>(),
    /** Rows or columns are about to be deleted; runs inside the deleting transaction. */
    deleteAxis: new Set<(sheetId: string, axis: Axis, doomed: ReadonlySet<string>) => void>(),
    /** A sheet is about to be removed; runs inside the removing transaction. */
    removeSheet: new Set<(sheetId: string) => void>(),
    /** The whole workbook is being replaced; runs inside that transaction. */
    clear: new Set<() => void>(),
    /**
     * Asked before a cell is written. Returning a string vetoes the edit with that reason
     * (data validation, protected ranges). Runs inside the writing transaction.
     */
    guard: new Set<(sheetId: string, row: number, col: number, next: { formula?: string; value?: Scalar }) => string | void>(),
    /** Typed input was stored in a cell; runs inside the writing transaction. */
    input: new Set<(sheetId: string, row: number, col: number, parsed: ParsedInput) => void>(),
  }

  private readonly ySheets: Y.Map<Y.Map<unknown>>
  private readonly yOrder: Y.Array<string>
  private readonly yMeta: Y.Map<unknown>
  private readonly shared_ = new Map<string, SharedEntry>()
  private readonly modules = new Map<ModuleClass<unknown>, unknown>()
  /** Changes observed during the current transaction, flushed once when it ends. */
  private pending: { structure: boolean; events: Y.YEvent<Y.AbstractType<unknown>>[] } | null = null
  /** Transaction origin for edits made here; it is what undo tracks. */
  private readonly origin = { workbook: true }
  private sheets = new Map<string, SheetState>()
  private order: string[] = []
  private listeners = new Set<(e: ChangeEvent) => void>()
  private idCounter = 0
  private destroyed = false
  private recalcDepth = 0

  constructor(doc: Y.Doc, options: { engine: CalcEngine }) {
    this.doc = doc
    this.engine = options.engine
    this.ySheets = doc.getMap(KERNEL_TYPES.sheets)
    this.yOrder = doc.getArray(KERNEL_TYPES.order)
    this.yMeta = doc.getMap(KERNEL_TYPES.meta)
    this.undoManager = new Y.UndoManager([this.ySheets, this.yOrder, this.yMeta], {
      trackedOrigins: new Set([this.origin]),
      // Every committed edit is its own undo step, as in a desktop spreadsheet.
      captureTimeout: 0,
    })
    this.rebuild()
    this.ySheets.observeDeep(this.onSheetsEvent)
    this.yOrder.observe(this.onStructureEvent)
    this.yMeta.observe(this.onStructureEvent)
    doc.on('afterTransaction', this.flush)
  }

  destroy(): void {
    this.destroyed = true
    this.ySheets.unobserveDeep(this.onSheetsEvent)
    this.yOrder.unobserve(this.onStructureEvent)
    this.yMeta.unobserve(this.onStructureEvent)
    for (const e of this.shared_.values()) e.map.unobserve(e.observer)
    this.doc.off('afterTransaction', this.flush)
    this.undoManager.destroy()
    this.listeners.clear()
  }

  // ---------- modules ----------

  /** The workbook's instance of a module, created on first use. */
  use<T>(Module: ModuleClass<T>): T {
    let m = this.modules.get(Module) as T | undefined
    if (m === undefined) this.modules.set(Module, (m = new Module(this)))
    return m
  }

  /**
   * A top-level shared map owned by a module. It joins the undo scope, and
   * `onChange` is called once per transaction that touched it, with the keys
   * that changed; its return value is the kind of change to announce.
   * `structural` maps force an engine reload when they change.
   */
  shared<T>(name: string, options: { structural?: boolean; onChange?: (keys: Set<string>, info: { rebuilt: boolean }) => ChangeKind | void } = {}): Y.Map<T> {
    const existing = this.shared_.get(name)
    if (existing) return existing.map as Y.Map<T>
    const map = this.doc.getMap<unknown>(name)
    const entry: SharedEntry = {
      map,
      structural: options.structural === true,
      onChange: options.onChange,
      changed: null,
      observer: (e) => {
        this.pending ??= { structure: false, events: [] }
        entry.changed ??= new Set()
        for (const k of e.keysChanged) entry.changed.add(k)
      },
    }
    map.observe(entry.observer)
    this.undoManager.addToScope(map)
    this.shared_.set(name, entry)
    return map as Y.Map<T>
  }

  /** Run several edits as one transaction and, unless told otherwise, one undo step. */
  batch<T>(fn: () => T, options: { undoable?: boolean } = {}): T {
    return this.doc.transact(fn, options.undoable === false ? { workbook: 'untracked', self: this.origin } : this.origin)
  }

  subscribe(fn: (e: ChangeEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(e: ChangeEvent): void {
    for (const fn of [...this.listeners]) fn(e)
  }

  /** A new id, unique without coordination: the Yjs client id is unique per session. */
  newId(): string {
    return `${this.doc.clientID.toString(36)}.${(this.idCounter++).toString(36)}`
  }

  private isLocal(origin: unknown): boolean {
    return origin === this.origin || origin === this.undoManager || (origin as { self?: unknown } | null)?.self === this.origin
  }

  private cells(s: SheetState): Y.Map<StoredCell> {
    return s.map.get('cells') as Y.Map<StoredCell>
  }
  private axis(s: SheetState, which: Axis): Y.Array<string> {
    return s.map.get(which) as Y.Array<string>
  }

  // ---------- derived state ----------

  private readSheets(dedupeNames: boolean): void {
    const next = new Map<string, SheetState>()
    const order: string[] = []
    const used = new Set<string>()
    for (const id of this.yOrder.toArray()) {
      const map = this.ySheets.get(id)
      if (!(map instanceof Y.Map) || next.has(id)) continue
      if (!(map.get('rows') instanceof Y.Array) || !(map.get('cols') instanceof Y.Array)) continue
      // Two people can rename different sheets to the same name; disambiguate deterministically.
      const base = String(map.get('name') ?? 'Sheet')
      let name = base
      if (dedupeNames) for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})`
      used.add(name.toLowerCase())
      const state: SheetState = { id, map, name, rowIds: [], colIds: [], rowIndex: new Map(), colIndex: new Map(), derived: new Map(), filled: new Set() }
      this.indexAxis(state)
      next.set(id, state)
      order.push(id)
    }
    this.sheets = next
    this.order = order
  }

  /** Rebuild every index and reload the engine from the document. */
  private rebuild(): void {
    const before = [...this.sheets.keys()]
    this.readSheets(true)
    for (const id of before) if (!this.sheets.has(id)) this.engine.removeSheet(id)
    this.engine.date1904 = this.yMeta.get('date1904') === true
    for (const s of this.sheets.values()) {
      this.engine.setSheet(s.id, s.name)
      this.engine.clearSheet(s.id)
    }
    for (const s of this.sheets.values()) this.cells(s).forEach((cell, key) => this.pushCell(s, key, cell))
    for (const fn of this.hooks.load) fn()
    this.trackFilled(this.engine.recalc())
    for (const fn of this.hooks.recalc) this.trackFilled(fn(null))
  }

  /**
   * Recalculate after telling the engine something that is not cell content:
   * which rows are hidden, say. Runs the same hooks and announces the change
   * like any other. A module may call this from inside one of those hooks;
   * the depth is bounded so two modules cannot keep each other going.
   */
  recalculate(): void {
    if (this.recalcDepth >= 4) return
    this.recalcDepth++
    try {
      let cells = this.engine.recalc()
      for (const fn of this.hooks.recalc) cells = cells.concat(fn(cells))
      this.trackFilled(cells)
      if (cells.length > 0) this.emit({ kind: 'cells', local: true, cells })
    } finally {
      this.recalcDepth--
    }
  }

  /**
   * Keep track of which cells show a value that nobody stored there: the
   * engine filled them in from an array formula elsewhere. They count as
   * content (a search finds them, a copy takes them) but they are not saved.
   */
  private trackFilled(cells: CellAddress[]): void {
    for (const c of cells) {
      const s = this.sheets.get(c.sheet)
      if (!s) continue
      const pos = posKey(c.row, c.col)
      if (!s.derived.has(pos) && !this.stored(s, c.row, c.col) && this.engine.getValue(c.sheet, c.row, c.col) !== null) s.filled.add(pos)
      else s.filled.delete(pos)
    }
  }

  private indexAxis(s: SheetState): void {
    const build = (ids: string[], out: string[], index: Map<string, number>) => {
      for (const id of ids) {
        // A row moved concurrently by two people appears twice; the first occurrence wins.
        if (index.has(id)) continue
        index.set(id, out.length)
        out.push(id)
      }
    }
    s.rowIds = []
    s.colIds = []
    s.rowIndex = new Map()
    s.colIndex = new Map()
    build(this.axis(s, 'rows').toArray(), s.rowIds, s.rowIndex)
    build(this.axis(s, 'cols').toArray(), s.colIds, s.colIndex)
  }

  /** Send one stored cell to the engine at its current position. */
  private pushCell(s: SheetState, key: string, cell: StoredCell | undefined): void {
    const [r, c] = splitCellKey(key)
    const row = s.rowIndex.get(r)
    const col = s.colIndex.get(c)
    if (row === undefined || col === undefined) return // its row or column was deleted
    if (s.derived.has(posKey(row, col))) return // a module's computed value is shown here and wins
    if (!cell) this.engine.setCell(s.id, row, col, null)
    else if ('f' in cell) this.engine.setCell(s.id, row, col, { formula: renderFormula(cell.f, s.id, this) })
    else this.engine.setCell(s.id, row, col, { value: cell.v })
  }

  private onSheetsEvent = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    this.pending ??= { structure: false, events: [] }
    this.pending.events.push(...events)
  }
  private onStructureEvent = (): void => {
    this.pending ??= { structure: false, events: [] }
    this.pending.structure = true
  }

  /** Apply everything one transaction changed, in a single pass. */
  private flush = (tx: Y.Transaction): void => {
    const pending = this.pending
    if (this.destroyed || !pending) return
    this.pending = null
    const local = this.isLocal(tx.origin)
    let structure = pending.structure
    const cellEvents: { sheetId: string; e: Y.YEvent<Y.AbstractType<unknown>> }[] = []
    for (const e of pending.events) {
      const [sheetId, part] = e.path as [string?, string?]
      if (sheetId !== undefined && part === 'cells') cellEvents.push({ sheetId, e })
      else structure = true // rows, columns, a sheet's name, or the set of sheets
    }
    const touched = [...this.shared_.values()].filter((e) => e.changed)
    if (touched.some((e) => e.structural)) structure = true

    const kinds = new Set<ChangeKind>()
    let cells: CellAddress[] | undefined
    if (structure) {
      // Positions moved, so reload the engine from the document.
      this.rebuild()
    } else if (cellEvents.length > 0) {
      for (const { sheetId, e } of cellEvents) {
        const s = this.sheets.get(sheetId)
        if (!s) continue
        const map = e.target as Y.Map<StoredCell>
        for (const key of e.changes.keys.keys()) this.pushCell(s, key, map.get(key))
      }
      cells = this.engine.recalc()
      for (const fn of this.hooks.recalc) cells = cells.concat(fn(cells))
      this.trackFilled(cells)
      kinds.add('cells')
    }
    for (const entry of touched) {
      const keys = entry.changed!
      entry.changed = null
      const kind = entry.onChange?.(keys, { rebuilt: structure })
      if (kind) {
        if (kind === 'cells' && !kinds.has('cells')) cells = undefined
        kinds.add(kind)
      }
    }
    if (structure) this.emit({ kind: 'structure', local })
    else for (const kind of kinds) this.emit(kind === 'cells' && cells ? { kind, local, cells } : { kind, local })
  }

  // ---------- positions and ids ----------

  sheetIdByName(name: string): string | undefined {
    const lower = name.toLowerCase()
    for (const s of this.sheets.values()) if (s.name.toLowerCase() === lower) return s.id
    return undefined
  }
  sheetName(sheetId: string): string | undefined {
    return this.sheets.get(sheetId)?.name
  }
  rowId(sheetId: string, index: number): string | undefined {
    return this.sheets.get(sheetId)?.rowIds[index]
  }
  colId(sheetId: string, index: number): string | undefined {
    return this.sheets.get(sheetId)?.colIds[index]
  }
  rowIndex(sheetId: string, id: string): number | undefined {
    return this.sheets.get(sheetId)?.rowIndex.get(id)
  }
  colIndex(sheetId: string, id: string): number | undefined {
    return this.sheets.get(sheetId)?.colIndex.get(id)
  }
  /** The ids of a sheet's rows or columns, in display order. Do not mutate. */
  axisIds(sheetId: string, axis: Axis): readonly string[] {
    const s = this.sheets.get(sheetId)
    return s ? (axis === 'rows' ? s.rowIds : s.colIds) : []
  }
  /** The range clipped to the sheet's current extent. */
  clip(sheetId: string, range: RangePos): RangePos {
    const s = this.need(sheetId)
    return { r1: Math.max(0, range.r1), c1: Math.max(0, range.c1), r2: Math.min(range.r2, s.rowIds.length - 1), c2: Math.min(range.c2, s.colIds.length - 1) }
  }

  get isEmpty(): boolean {
    return this.order.length === 0
  }
  get sheetIds(): readonly string[] {
    return this.order
  }
  hasSheet(sheetId: string): boolean {
    return this.sheets.has(sheetId)
  }
  rowCount(sheetId: string): number {
    return this.sheets.get(sheetId)?.rowIds.length ?? 0
  }
  colCount(sheetId: string): number {
    return this.sheets.get(sheetId)?.colIds.length ?? 0
  }
  get date1904(): boolean {
    return this.engine.date1904
  }
  setDate1904(on: boolean): void {
    this.batch(() => this.yMeta.set('date1904', on))
  }

  private need(sheetId: string): SheetState {
    const s = this.sheets.get(sheetId)
    if (!s) throw new Error(`Unknown sheet ${sheetId}`)
    return s
  }

  private stored(s: SheetState, row: number, col: number): StoredCell | undefined {
    const r = s.rowIds[row]
    const c = s.colIds[col]
    return r === undefined || c === undefined ? undefined : this.cells(s).get(cellKey(r, c))
  }

  // ---------- reading cells ----------

  /** The computed value shown in the cell. */
  getValue(sheetId: string, row: number, col: number): Scalar {
    return this.engine.getValue(sheetId, row, col)
  }

  /** What the cell holds: a formula in A1 notation as of now, or a literal. Derived cells read as their value. */
  getContent(sheetId: string, row: number, col: number): { formula: string } | { value: Scalar } | undefined {
    const s = this.sheets.get(sheetId)
    if (!s) return undefined
    if (s.derived.has(posKey(row, col))) return { value: this.engine.getValue(sheetId, row, col) }
    const cell = this.stored(s, row, col)
    if (!cell) return this.isFilled(sheetId, row, col) ? { value: this.engine.getValue(sheetId, row, col) } : undefined
    return 'f' in cell ? { formula: renderFormula(cell.f, sheetId, this) } : { value: cell.v }
  }

  getFormula(sheetId: string, row: number, col: number): string | undefined {
    const c = this.getContent(sheetId, row, col)
    return c && 'formula' in c ? c.formula : undefined
  }

  /** What the editor shows for the cell: "=formula" or the literal as typed. */
  getInput(sheetId: string, row: number, col: number): string {
    const c = this.getContent(sheetId, row, col)
    return !c ? '' : 'formula' in c ? '=' + c.formula : valueToInput(c.value)
  }

  /** Visit the position of every cell that has content, stored or derived. */
  forEachCell(sheetId: string, cb: (row: number, col: number) => void): void {
    const s = this.sheets.get(sheetId)
    if (!s) return
    for (const key of this.cells(s).keys()) {
      const [r, c] = splitCellKey(key)
      const row = s.rowIndex.get(r)
      const col = s.colIndex.get(c)
      if (row !== undefined && col !== undefined && !s.derived.has(posKey(row, col))) cb(row, col)
    }
    for (const pos of s.derived.keys()) cb(posRow(pos), posCol(pos))
    for (const pos of s.filled) if (!s.derived.has(pos) && this.engine.getValue(sheetId, posRow(pos), posCol(pos)) !== null) cb(posRow(pos), posCol(pos))
  }

  /**
   * True when the cell shows part of an array that a formula in another cell
   * produced. Typing into it puts content in the array's way.
   */
  isFilled(sheetId: string, row: number, col: number): boolean {
    const s = this.sheets.get(sheetId)
    return s !== undefined && s.filled.size > 0 && s.filled.has(posKey(row, col)) && this.engine.getValue(sheetId, row, col) !== null
  }

  /** Size of the area that holds content. */
  usedRange(sheetId: string): { rows: number; cols: number } {
    let rows = 0
    let cols = 0
    this.forEachCell(sheetId, (r, c) => {
      if (r >= rows) rows = r + 1
      if (c >= cols) cols = c + 1
    })
    return { rows, cols }
  }

  // ---------- derived cells ----------

  /**
   * Show a computed value at a cell, hiding whatever is stored there. The
   * value lives only in the engine, so formulas can read it; the caller
   * recalculates afterwards. Used by modules whose output is derived.
   */
  claim(sheetId: string, row: number, col: number, owner: string, value: Scalar): void {
    const s = this.need(sheetId)
    s.derived.set(posKey(row, col), owner)
    this.engine.setCell(sheetId, row, col, value === null ? null : { value })
  }

  /** Give a claimed cell back; what is stored there shows again. */
  release(sheetId: string, row: number, col: number, owner: string): void {
    const s = this.sheets.get(sheetId)
    const pos = posKey(row, col)
    if (!s || s.derived.get(pos) !== owner) return
    s.derived.delete(pos)
    this.engine.setCell(sheetId, row, col, null)
    const r = s.rowIds[row]
    const c = s.colIds[col]
    if (r !== undefined && c !== undefined) this.pushCell(s, cellKey(r, c), this.cells(s).get(cellKey(r, c)))
  }

  /** Which module computes this cell, if any. Derived cells cannot be edited directly. */
  derivedOwner(sheetId: string, row: number, col: number): string | undefined {
    return this.sheets.get(sheetId)?.derived.get(posKey(row, col))
  }
  isDerived(sheetId: string, row: number, col: number): boolean {
    return this.derivedOwner(sheetId, row, col) !== undefined
  }

  // ---------- editing cells ----------

  /** Returns the reason if a guard refused the edit. */
  setCellInput(sheetId: string, row: number, col: number, input: string): string | undefined {
    return this.setCells(sheetId, [{ row, col, input }])[0]?.reason
  }

  /**
   * Apply a batch of edits as one undo step. Grows the grid if an edit lands
   * outside it. Returns the edits a guard refused; the rest are applied.
   */
  setCells(sheetId: string, edits: CellEdit[]): Rejection[] {
    const rejected: Rejection[] = []
    if (edits.length === 0) return rejected
    this.batch(() => {
      let maxRow = 0
      let maxCol = 0
      for (const e of edits) {
        if (e.row > maxRow) maxRow = e.row
        if (e.col > maxCol) maxCol = e.col
      }
      this.ensureSize(sheetId, maxRow + 1, maxCol + 1)
      const s = this.need(sheetId)
      const cells = this.cells(s)
      for (const e of edits) {
        const r = s.rowIds[e.row]
        const c = s.colIds[e.col]
        if (r === undefined || c === undefined) continue
        const key = cellKey(r, c)
        let formula = e.formula
        let value = e.value
        const parsed = e.input === undefined ? undefined : parseInput(e.input)
        if (parsed) {
          formula = parsed.formula
          value = parsed.value
        }
        let reason: string | void = undefined
        for (const fn of this.hooks.guard) if ((reason = fn(sheetId, e.row, e.col, formula !== undefined ? { formula } : { value: value ?? null }))) break
        if (reason) {
          rejected.push({ row: e.row, col: e.col, reason })
          continue
        }
        if (parsed) for (const fn of this.hooks.input) fn(sheetId, e.row, e.col, parsed)
        if (formula !== undefined) cells.set(key, { f: anchorFormula(formula, sheetId, this) })
        else if (value === undefined || value === null) {
          if (cells.has(key)) cells.delete(key)
        } else cells.set(key, { v: value })
      }
    })
    return rejected
  }

  /**
   * Remove the content of every cell in the range. Guards are asked about each
   * cell that holds something, as for any other edit; returns those they refused.
   */
  clearRange(sheetId: string, range: RangePos): Rejection[] {
    const rejected: Rejection[] = []
    this.batch(() => {
      const s = this.need(sheetId)
      const cells = this.cells(s)
      const { r1, c1, r2, c2 } = this.clip(sheetId, range)
      const drop = (key: string, row: number, col: number) => {
        let reason: string | void = undefined
        for (const fn of this.hooks.guard) if ((reason = fn(sheetId, row, col, { value: null }))) break
        if (reason) rejected.push({ row, col, reason })
        else cells.delete(key)
      }
      // For large selections it is cheaper to walk what exists than every position.
      if ((r2 - r1 + 1) * (c2 - c1 + 1) > cells.size * 2) {
        for (const key of [...cells.keys()]) {
          const [r, c] = splitCellKey(key)
          const row = s.rowIndex.get(r)
          const col = s.colIndex.get(c)
          if (row !== undefined && col !== undefined && row >= r1 && row <= r2 && col >= c1 && col <= c2) drop(key, row, col)
        }
        return
      }
      for (let r = r1; r <= r2; r++)
        for (let c = c1; c <= c2; c++) {
          const key = cellKey(s.rowIds[r]!, s.colIds[c]!)
          if (cells.has(key)) drop(key, r, c)
        }
    })
    return rejected
  }

  // ---------- rows & columns ----------

  /** Grow the grid so it has at least this many rows and columns. Part of the caller's undo step. */
  ensureSize(sheetId: string, rows: number, cols: number): void {
    const s = this.need(sheetId)
    const addRows = Math.min(rows, MAX_ROWS) - s.rowIds.length
    const addCols = Math.min(cols, MAX_COLS) - s.colIds.length
    if (addRows <= 0 && addCols <= 0) return
    this.batch(() => {
      if (addRows > 0) this.axis(s, 'rows').push(Array.from({ length: addRows }, () => this.newId()))
      if (addCols > 0) this.axis(s, 'cols').push(Array.from({ length: addCols }, () => this.newId()))
      // Observers run when the outermost transaction ends; index now so the caller can address the new cells.
      this.indexAxis(s)
    })
  }

  insertRows(sheetId: string, at: number, count = 1): void {
    this.insertAxis(sheetId, 'rows', at, count)
  }
  insertCols(sheetId: string, at: number, count = 1): void {
    this.insertAxis(sheetId, 'cols', at, count)
  }
  deleteRows(sheetId: string, at: number, count = 1): void {
    this.deleteAxis(sheetId, 'rows', at, count)
  }
  deleteCols(sheetId: string, at: number, count = 1): void {
    this.deleteAxis(sheetId, 'cols', at, count)
  }

  private insertAxis(sheetId: string, which: Axis, at: number, count: number): void {
    const s = this.need(sheetId)
    const ids = which === 'rows' ? s.rowIds : s.colIds
    count = Math.min(count, (which === 'rows' ? MAX_ROWS : MAX_COLS) - ids.length)
    if (count <= 0) return
    this.batch(() => {
      // Insert relative to a neighbouring id, not a number: the shared array may hold
      // duplicate ids that the local index hides.
      const y = this.axis(s, which)
      const pos = at >= ids.length ? y.length : y.toArray().indexOf(ids[at]!)
      y.insert(Math.max(0, pos), Array.from({ length: count }, () => this.newId()))
    })
  }

  private deleteAxis(sheetId: string, which: Axis, at: number, count: number): void {
    const s = this.need(sheetId)
    const ids = which === 'rows' ? s.rowIds : s.colIds
    const doomed = new Set(ids.slice(at, at + count))
    if (doomed.size === 0 || doomed.size >= ids.length) return // never delete the last row/column
    this.batch(() => {
      this.shrinkRanges(s, which, doomed)
      // Remove the content that lived there, so it does not linger unreachable.
      const cells = this.cells(s)
      const part = which === 'rows' ? 0 : 1
      for (const key of [...cells.keys()]) if (doomed.has(splitCellKey(key)[part])) cells.delete(key)
      for (const fn of this.hooks.deleteAxis) fn(sheetId, which, doomed)
      // Delete by id, back to front, so duplicates and index shifts cannot misdirect us.
      const y = this.axis(s, which)
      const arr = y.toArray()
      for (let i = arr.length - 1; i >= 0; i--) if (doomed.has(arr[i]!)) y.delete(i, 1)
    })
  }

  /**
   * Before rows/columns disappear, pull in the ends of ranges that rest on
   * them: deleting row 1 turns SUM(A1:A5) into a sum of what was A2:A5 rather
   * than #REF!. Single-cell references to deleted cells are left to dangle,
   * which is the correct #REF!.
   */
  private shrinkRanges(target: SheetState, which: Axis, doomed: Set<string>): void {
    const slot = which === 'rows' ? 0 : 1
    const ids = which === 'rows' ? target.rowIds : target.colIds
    const index = which === 'rows' ? target.rowIndex : target.colIndex
    const nearest = (from: number, towards: number): string | undefined => {
      const step = towards >= from ? 1 : -1
      for (let i = from; step > 0 ? i <= towards : i >= towards; i += step) if (!doomed.has(ids[i]!)) return ids[i]
      return undefined
    }
    for (const s of this.sheets.values()) {
      const cells = this.cells(s)
      cells.forEach((cell, key) => {
        if (!('f' in cell)) return
        let next: StoredFormula | undefined
        cell.f.r.forEach((ref, i) => {
          if (!ref.b || (ref.s ?? s.id) !== target.id) return
          const a = ref.a[slot]
          const b = ref.b[slot]
          if (typeof a !== 'string' || typeof b !== 'string') return
          const ai = index.get(a)
          const bi = index.get(b)
          if (ai === undefined || bi === undefined || (!doomed.has(a) && !doomed.has(b))) return
          const na = doomed.has(a) ? nearest(ai, bi) : a
          const nb = doomed.has(b) ? nearest(bi, ai) : b
          if (na === undefined || nb === undefined) return // the whole range is going
          next ??= { p: cell.f.p, r: cell.f.r.slice() }
          const end = (e: StoredEnd, v: string): StoredEnd => (slot === 0 ? [v, e[1], e[2]] : [e[0], v, e[2]])
          next.r[i] = { ...ref, a: end(ref.a, na), b: end(ref.b, nb) }
        })
        if (next) cells.set(key, { f: next })
      })
    }
  }

  // ---------- sheets ----------

  private uniqueName(base: string, except?: string): string {
    const taken = new Set([...this.sheets.values()].filter((s) => s.id !== except).map((s) => s.name.toLowerCase()))
    if (!taken.has(base.toLowerCase())) return base
    const stem = base.replace(/\s*\(?\d+\)?$/, '') || base
    for (let n = 2; ; n++) {
      const name = /^Sheet$/i.test(stem) ? `${stem}${n}` : `${stem} (${n})`
      if (!taken.has(name.toLowerCase())) return name
    }
  }

  /**
   * Add a sheet. With `fixedId`, the sheet's id and its row and column ids are
   * derived from that string instead of from this client, so replicas that
   * each create "the same" sheet converge on one (see `initBlank`).
   */
  addSheet(name?: string, rows = 1000, cols = 26, options: { fixedId?: string } = {}): string {
    const fixed = options.fixedId
    const id = fixed ?? this.newId()
    this.batch(() => {
      const map = new Y.Map<unknown>()
      map.set('name', this.uniqueName(name ?? `Sheet${this.order.length + 1}`))
      const yRows = new Y.Array<string>()
      const yCols = new Y.Array<string>()
      yRows.push(Array.from({ length: Math.max(1, rows) }, (_, i) => (fixed ? `${id}.r${i.toString(36)}` : this.newId())))
      yCols.push(Array.from({ length: Math.max(1, cols) }, (_, i) => (fixed ? `${id}.c${i.toString(36)}` : this.newId())))
      map.set('rows', yRows)
      map.set('cols', yCols)
      map.set('cells', new Y.Map())
      this.ySheets.set(id, map)
      this.yOrder.push([id])
      // Index now, so the rest of this transaction can already address the sheet.
      this.readSheets(false)
    })
    return id
  }

  removeSheet(sheetId: string): void {
    if (this.order.length <= 1 || !this.sheets.has(sheetId)) return
    this.batch(() => {
      for (const fn of this.hooks.removeSheet) fn(sheetId)
      const arr = this.yOrder.toArray()
      for (let i = arr.length - 1; i >= 0; i--) if (arr[i] === sheetId) this.yOrder.delete(i, 1)
      this.ySheets.delete(sheetId)
    })
  }

  renameSheet(sheetId: string, name: string): void {
    const s = this.need(sheetId)
    const clean = name.replace(/[[\]:*?/\\]/g, '').trim().slice(0, 31)
    if (!clean || clean === s.name) return
    // Formulas need no rewriting: they hold the sheet's id and render its current name.
    this.batch(() => s.map.set('name', this.uniqueName(clean, sheetId)))
  }

  moveSheet(sheetId: string, toIndex: number): void {
    const from = this.order.indexOf(sheetId)
    if (from < 0 || from === toIndex) return
    this.batch(() => {
      const arr = this.yOrder.toArray()
      this.yOrder.delete(arr.indexOf(sheetId), 1)
      this.yOrder.insert(Math.max(0, Math.min(toIndex, this.yOrder.length)), [sheetId])
    })
  }

  /** Remove every sheet and everything modules store. Used before loading a file. */
  clear(): void {
    this.batch(() => {
      for (const fn of this.hooks.clear) fn()
      this.yOrder.delete(0, this.yOrder.length)
      for (const id of [...this.ySheets.keys()]) this.ySheets.delete(id)
      this.readSheets(false)
    })
  }

  // ---------- undo ----------

  undo(): void {
    this.undoManager.undo()
  }
  redo(): void {
    this.undoManager.redo()
  }
  get canUndo(): boolean {
    return this.undoManager.undoStack.length > 0
  }
  get canRedo(): boolean {
    return this.undoManager.redoStack.length > 0
  }
  /** Close the current undo step so the next edit starts a new one. */
  stopUndoCapture(): void {
    this.undoManager.stopCapturing()
  }
}
