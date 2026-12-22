import { FormulaSyntaxError, MAX_COLS, MAX_ROWS, err, scalarEquals, type CalcEngine, type CellAddress, type CellInput, type RangePos, type Scalar } from '@xyne-sheets/core'
import { evaluateCell, evaluateFormula, type EvalContext, type FnRegistry, type SheetView } from './eval'
import { createFunctions } from './functions'
import { parseFormula, type Node } from './parser'

/**
 * Incremental calculation engine.
 *
 * It is deliberately ignorant of collaboration and of the UI: callers describe
 * sheets positionally, call `recalc()`, and get back the cells whose values
 * changed. That makes it testable on its own and movable into a worker.
 *
 * Dependencies are tracked in the direction recalculation needs them:
 * "who reads this cell?" A cell reference is one map entry; a range is a
 * single shared node however many cells it covers, so SUM(A1:A10000) costs one
 * edge rather than ten thousand.
 *
 * A formula whose result is an array fills the cells below and to the right
 * of it. Those cells are real to every reader (a reference to one returns its
 * value) but belong to the formula. What they depend on is only known after
 * the formula has run, so a recalculation proceeds in rounds: a round that
 * changes what an array fills in makes those cells the seeds of the next.
 * Two arrays that want the same cell are settled by position, not by which
 * ran first: the one nearer the top-left keeps it and the other shows #SPILL!.
 */

export type { CellAddress, CellInput }

interface Cell {
  sheet: Sheet
  row: number
  col: number
  value: Scalar
  ast?: Node
  /** Undo functions for this cell's registrations in the dependency index. */
  unlink?: (() => void)[]
  volatile?: boolean
  /**
   * Set on a cell that an array formula elsewhere filled in: the cell holding
   * that formula. Such a cell has a value but no content of its own.
   */
  ghost?: Cell
  /** On a formula cell whose result is an array: how far it reaches, in rows and columns. */
  spill?: { rows: number; cols: number }
}

interface RangeNode {
  range: RangePos
  readers: Set<Cell>
}

/** Who reads what on one sheet, keyed by sheet name so it can exist before the sheet does. */
interface DepIndex {
  cells: Map<number, Set<Cell>>
  ranges: Map<string, RangeNode>
}

const key = (row: number, col: number) => row * MAX_COLS + col

class Sheet implements SheetView {
  cells = new Map<number, Cell>()
  /** Rows that are hidden: bit 0 by hand, bit 1 by a filter. */
  hidden = new Map<number, number>()
  maxRow = 0
  maxCol = 0
  constructor(
    readonly id: string,
    public name: string,
  ) {}
  get size() {
    return this.cells.size
  }
  valueAt(row: number, col: number): Scalar {
    return this.cells.get(key(row, col))?.value ?? null
  }
  forEachCell(cb: (row: number, col: number, value: Scalar) => void): void {
    for (const c of this.cells.values()) cb(c.row, c.col, c.value)
  }
  rowState(row: number): number {
    return this.hidden.size === 0 ? 0 : (this.hidden.get(row) ?? 0)
  }
}

export class Engine implements CalcEngine {
  private sheets = new Map<string, Sheet>()
  private byName = new Map<string, Sheet>()
  private deps = new Map<string, DepIndex>()
  private names = new Map<string, Node>()
  private nameReaders = new Map<string, Set<Cell>>()
  private dirty = new Set<Cell>()
  private volatile = new Set<Cell>()
  /** Formulas whose result depends on which rows are hidden. */
  private watchers = new Set<Cell>()
  /** Cells removed since the last recalc, reported so views can clear them. */
  private removed: CellAddress[] = []
  /** Array formulas that could not lay out their result. They try again whenever room may have appeared. */
  private blocked = new Set<Cell>()
  private readonly fns: FnRegistry
  date1904 = false

  constructor(fns: FnRegistry = createFunctions()) {
    this.fns = fns
  }

  // ---------- structure ----------

  /** Add a sheet, or rename an existing one. */
  setSheet(id: string, name: string): void {
    const lower = name.toLowerCase()
    let sheet = this.sheets.get(id)
    if (sheet) {
      if (sheet.name.toLowerCase() === lower) return
      this.touchReaders(sheet.name.toLowerCase())
      this.byName.delete(sheet.name.toLowerCase())
      sheet.name = name
    } else {
      sheet = new Sheet(id, name)
      this.sheets.set(id, sheet)
    }
    this.byName.set(lower, sheet)
    // Formulas written against this name before it existed now resolve.
    this.touchReaders(lower)
    // The sheet's own formulas read "their" sheet under its new name.
    for (const c of sheet.cells.values()) if (c.ast) this.link(c)
  }

  removeSheet(id: string): void {
    const sheet = this.sheets.get(id)
    if (!sheet) return
    this.clearSheet(id)
    this.sheets.delete(id)
    this.byName.delete(sheet.name.toLowerCase())
    this.touchReaders(sheet.name.toLowerCase())
  }

  /** Drop every cell of a sheet; used before reloading it after rows or columns move. */
  clearSheet(id: string): void {
    const sheet = this.sheets.get(id)
    if (!sheet) return
    for (const c of sheet.cells.values()) {
      this.unlink(c)
      this.dirty.delete(c)
      this.volatile.delete(c)
      this.watchers.delete(c)
      this.blocked.delete(c)
      delete c.spill
      this.removed.push({ sheet: id, row: c.row, col: c.col })
    }
    sheet.cells.clear()
    sheet.hidden.clear()
    sheet.maxRow = sheet.maxCol = 0
    this.touchReaders(sheet.name.toLowerCase())
  }

  hasSheet(id: string): boolean {
    return this.sheets.has(id)
  }

  setName(name: string, formula: string | null): void {
    const lower = name.toLowerCase()
    if (formula === null) this.names.delete(lower)
    else {
      try {
        this.names.set(lower, parseFormula(formula))
      } catch {
        this.names.set(lower, { t: 'err', v: '#NAME?' })
      }
    }
    // Copy first: link() removes and re-adds the cell in this very set.
    for (const c of [...(this.nameReaders.get(lower) ?? [])]) {
      this.link(c) // the name's own references may have changed
      this.dirty.add(c)
    }
  }

  // ---------- cells ----------

  setCell(sheetId: string, row: number, col: number, input: CellInput | null): void {
    const sheet = this.sheets.get(sheetId)
    if (!sheet) throw new Error(`Unknown sheet ${sheetId}`)
    const k = key(row, col)
    let cell = sheet.cells.get(k)
    const empty = input === null || (input.formula === undefined && (input.value === undefined || input.value === null))
    if (empty) {
      // Nothing of the caller's is here; what an array formula filled in stays.
      if (!cell || cell.ghost) return
      this.unlink(cell)
      this.volatile.delete(cell)
      this.watchers.delete(cell)
      this.release(cell)
      sheet.cells.delete(k)
      cell.value = null
      delete cell.ast
      this.dirty.add(cell) // still propagates to readers; dropped after recalc
      this.removed.push({ sheet: sheetId, row, col })
      this.retryBlocked()
      return
    }
    if (cell?.ghost) {
      // Content typed over part of an array: the cell becomes the caller's, and the array no longer fits.
      this.dirty.add(cell.ghost)
      delete cell.ghost
    }
    if (!cell) {
      cell = { sheet, row, col, value: null }
      sheet.cells.set(k, cell)
      if (row > sheet.maxRow) sheet.maxRow = row
      if (col > sheet.maxCol) sheet.maxCol = col
    }
    this.unlink(cell)
    this.volatile.delete(cell)
    this.watchers.delete(cell)
    this.release(cell)
    delete cell.ast
    if (input!.formula !== undefined) {
      try {
        cell.ast = parseFormula(input!.formula)
        this.link(cell)
      } catch (e) {
        if (!(e instanceof FormulaSyntaxError)) throw e
        cell.value = err('#ERROR!', e.message)
      }
    } else {
      cell.value = input!.value ?? null
    }
    this.dirty.add(cell)
  }

  setRowHidden(sheetId: string, row: number, layer: 0 | 1, hidden: boolean): void {
    const sheet = this.sheets.get(sheetId)
    if (!sheet) return
    const before = sheet.hidden.get(row) ?? 0
    const after = hidden ? before | (1 << layer) : before & ~(1 << layer)
    if (after === before) return
    if (after === 0) sheet.hidden.delete(row)
    else sheet.hidden.set(row, after)
    for (const c of this.watchers) this.dirty.add(c)
  }

  getValue(sheetId: string, row: number, col: number): Scalar {
    return this.sheets.get(sheetId)?.valueAt(row, col) ?? null
  }

  /** Evaluate a one-off formula against the current state (e.g. a status-bar aggregate). */
  evaluate(sheetId: string, formula: string, row = 0, col = 0): Scalar {
    const sheet = this.sheets.get(sheetId)
    if (!sheet) return err('#REF!')
    try {
      return evaluateCell(parseFormula(formula), this.context(sheet, row, col), this.fns)
    } catch (e) {
      if (e instanceof FormulaSyntaxError) return err('#ERROR!', e.message)
      throw e
    }
  }

  // ---------- dependency index ----------

  private index(sheetLower: string): DepIndex {
    let idx = this.deps.get(sheetLower)
    if (!idx) this.deps.set(sheetLower, (idx = { cells: new Map(), ranges: new Map() }))
    return idx
  }

  private unlink(cell: Cell): void {
    if (cell.unlink) for (const undo of cell.unlink) undo()
    delete cell.unlink
  }

  /** Register `cell` as a reader of everything its formula mentions. */
  private link(cell: Cell): void {
    this.unlink(cell)
    const undo: (() => void)[] = []
    cell.volatile = false
    let watches = false
    const own = cell.sheet.name.toLowerCase()
    const visit = (n: Node | null, depth: number): void => {
      if (!n) return
      switch (n.t) {
        case 'ref': {
          const idx = this.index(n.sheet === undefined ? own : n.sheet.toLowerCase())
          if (!n.b) {
            const k = key(n.a.row!, n.a.col!)
            let set = idx.cells.get(k)
            if (!set) idx.cells.set(k, (set = new Set()))
            set.add(cell)
            undo.push(() => {
              set!.delete(cell)
              if (set!.size === 0) idx.cells.delete(k)
            })
          } else {
            const range: RangePos = {
              r1: Math.min(n.a.row ?? 0, n.b.row ?? 0),
              r2: n.a.row === null || n.b.row === null ? MAX_ROWS - 1 : Math.max(n.a.row, n.b.row),
              c1: Math.min(n.a.col ?? 0, n.b.col ?? 0),
              c2: n.a.col === null || n.b.col === null ? MAX_COLS - 1 : Math.max(n.a.col, n.b.col),
            }
            const rk = `${range.r1},${range.c1},${range.r2},${range.c2}`
            let node = idx.ranges.get(rk)
            if (!node) idx.ranges.set(rk, (node = { range, readers: new Set() }))
            node.readers.add(cell)
            undo.push(() => {
              node!.readers.delete(cell)
              if (node!.readers.size === 0) idx.ranges.delete(rk)
            })
          }
          break
        }
        case 'name': {
          const lower = n.name.toLowerCase()
          let set = this.nameReaders.get(lower)
          if (!set) this.nameReaders.set(lower, (set = new Set()))
          set.add(cell)
          undo.push(() => set!.delete(cell))
          // A name is transparent: the cell also reads whatever the name refers to.
          if (depth < 8) visit(this.names.get(lower) ?? null, depth + 1)
          break
        }
        case 'call':
          if (this.fns.get(n.fn)?.volatile) cell.volatile = true
          if (this.fns.get(n.fn)?.visibility) watches = true
          n.args.forEach((a) => visit(a, depth))
          break
        case 'unary':
          visit(n.x, depth)
          break
        case 'binary':
          visit(n.l, depth)
          visit(n.r, depth)
          break
        case 'array':
          n.rows.forEach((r) => r.forEach((x) => visit(x, depth)))
          break
        default:
      }
    }
    visit(cell.ast ?? null, 0)
    cell.unlink = undo
    if (cell.volatile) this.volatile.add(cell)
    else this.volatile.delete(cell)
    if (watches) this.watchers.add(cell)
    else this.watchers.delete(cell)
  }

  /** Mark dirty every formula that reads anything on the named sheet. */
  private touchReaders(sheetLower: string): void {
    const idx = this.deps.get(sheetLower)
    if (!idx) return
    for (const set of idx.cells.values()) for (const c of set) this.dirty.add(c)
    for (const node of idx.ranges.values()) for (const c of node.readers) this.dirty.add(c)
  }

  private readersOf(cell: Cell, out: Cell[]): void {
    const idx = this.deps.get(cell.sheet.name.toLowerCase())
    if (!idx) return
    const direct = idx.cells.get(key(cell.row, cell.col))
    if (direct) for (const c of direct) out.push(c)
    for (const node of idx.ranges.values()) {
      const r = node.range
      if (cell.row >= r.r1 && cell.row <= r.r2 && cell.col >= r.c1 && cell.col <= r.c2) for (const c of node.readers) out.push(c)
    }
  }

  // ---------- recalculation ----------

  private context(sheet: Sheet, row: number, col: number): EvalContext {
    return {
      sheet: sheet.name.toLowerCase(),
      row,
      col,
      date1904: this.date1904,
      nameDepth: 0,
      getSheet: (name) => this.byName.get(name),
      getName: (name) => this.names.get(name),
    }
  }

  // ---------- arrays that fill other cells ----------

  /** Give back every cell an array formula filled in. Their readers recalculate, and blocked arrays get another try. */
  private release(anchor: Cell): void {
    this.blocked.delete(anchor)
    const extent = anchor.spill
    if (!extent) return
    delete anchor.spill
    let freed = false
    for (let r = 0; r < extent.rows; r++)
      for (let c = 0; c < extent.cols; c++) {
        if (r === 0 && c === 0) continue
        const k = key(anchor.row + r, anchor.col + c)
        const g = anchor.sheet.cells.get(k)
        if (g?.ghost !== anchor) continue
        anchor.sheet.cells.delete(k)
        g.value = null
        delete g.ghost
        this.dirty.add(g)
        this.removed.push({ sheet: anchor.sheet.id, row: g.row, col: g.col })
        freed = true
      }
    if (freed) this.retryBlocked()
  }

  private retryBlocked(): void {
    for (const b of this.blocked) this.dirty.add(b)
  }

  /**
   * Lay an array out from its formula's cell. Returns what the formula's own
   * cell shows: the top-left element, or #SPILL! when the array does not fit.
   */
  private fill(anchor: Cell, array: Scalar[][]): Scalar {
    const sheet = anchor.sheet
    const rows = array.length
    const cols = array[0]?.length ?? 0
    let fits = anchor.row + rows <= MAX_ROWS && anchor.col + cols <= MAX_COLS
    const taken: Cell[] = []
    for (let r = 0; fits && r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (r === 0 && c === 0) continue
        const at = sheet.cells.get(key(anchor.row + r, anchor.col + c))
        if (!at || at.ghost === anchor) continue
        // Someone's own content is in the way, or another array's that has the better claim.
        if (!at.ghost || key(at.ghost.row, at.ghost.col) < key(anchor.row, anchor.col)) {
          fits = false
          break
        }
        taken.push(at)
      }
    if (!fits) {
      this.release(anchor)
      this.blocked.add(anchor)
      return err('#SPILL!', 'The result does not fit: cells below or to the right are not empty')
    }
    // Cells taken from an array with the weaker claim: that array runs again and finds itself blocked.
    for (const at of taken) {
      this.dirty.add(at.ghost!)
      at.ghost = anchor
    }
    const before = anchor.spill
    if (before && (before.rows > rows || before.cols > cols)) {
      // The array shrank: give back what it no longer covers.
      for (let r = 0; r < before.rows; r++)
        for (let c = 0; c < before.cols; c++) {
          if (r < rows && c < cols) continue
          const k = key(anchor.row + r, anchor.col + c)
          const g = sheet.cells.get(k)
          if (g?.ghost !== anchor) continue
          sheet.cells.delete(k)
          g.value = null
          delete g.ghost
          this.dirty.add(g)
          this.removed.push({ sheet: sheet.id, row: g.row, col: g.col })
        }
      this.retryBlocked()
    }
    anchor.spill = { rows, cols }
    this.blocked.delete(anchor)
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (r === 0 && c === 0) continue
        const row = anchor.row + r
        const col = anchor.col + c
        const k = key(row, col)
        const value = array[r]![c] ?? null
        let g = sheet.cells.get(k)
        if (!g) {
          g = { sheet, row, col, value: null, ghost: anchor }
          sheet.cells.set(k, g)
          if (row > sheet.maxRow) sheet.maxRow = row
          if (col > sheet.maxCol) sheet.maxCol = col
          this.dirty.add(g)
        } else if (!scalarEquals(g.value, value)) this.dirty.add(g)
        g.value = value
      }
    return array[0]![0] ?? 0
  }

  /**
   * Bring every value up to date and report what changed.
   *
   * 1. Flood from the edited cells along reader edges to find the affected set.
   * 2. Order it topologically (Kahn) so each formula runs once, after its inputs.
   * 3. Whatever cannot be ordered sits on, or downstream of, a cycle.
   *
   * Then again, for as long as a round changed what some array fills in.
   */
  recalc(): CellAddress[] {
    const changed = this.round(true)
    // An array that keeps growing by reading itself would never settle; stop it.
    let extra = 0
    for (; this.dirty.size > 0 && extra < 50; extra++) for (const c of this.round(false)) changed.push(c)
    // Only further rounds can report a cell twice; the common single round needs no second pass.
    if (extra === 0) return changed
    const seen = new Set<number>()
    const ids = new Map<string, number>()
    return changed.filter((c) => {
      let sheet = ids.get(c.sheet)
      if (sheet === undefined) ids.set(c.sheet, (sheet = ids.size))
      const k = (sheet * MAX_ROWS + c.row) * MAX_COLS + c.col
      return seen.has(k) ? false : (seen.add(k), true)
    })
  }

  private round(first: boolean): CellAddress[] {
    const seeds = new Set<Cell>(this.dirty)
    if (first) for (const c of this.volatile) seeds.add(c)
    this.dirty.clear()
    const removed = this.removed
    this.removed = []

    const affected = new Set<Cell>(seeds)
    const edges = new Map<Cell, Cell[]>()
    const indegree = new Map<Cell, number>()
    const queue: Cell[] = [...seeds]
    for (let i = 0; i < queue.length; i++) {
      const cell = queue[i]!
      const readers: Cell[] = []
      this.readersOf(cell, readers)
      if (readers.length === 0) continue
      const unique = [...new Set(readers)]
      edges.set(cell, unique)
      for (const r of unique) {
        indegree.set(r, (indegree.get(r) ?? 0) + 1)
        if (!affected.has(r)) {
          affected.add(r)
          queue.push(r)
        }
      }
    }

    const changed: CellAddress[] = []
    const report = (c: Cell) => changed.push({ sheet: c.sheet.id, row: c.row, col: c.col })
    const ready: Cell[] = []
    for (const c of affected) if (!indegree.get(c)) ready.push(c)
    let done = 0
    for (let i = 0; i < ready.length; i++) {
      const cell = ready[i]!
      done++
      if (cell.ast) {
        const before = cell.value
        const result = evaluateFormula(cell.ast, this.context(cell.sheet, cell.row, cell.col), this.fns)
        if (result.array) cell.value = this.fill(cell, result.array)
        else {
          if (cell.spill || this.blocked.has(cell)) this.release(cell)
          cell.value = result.value
        }
        if (seeds.has(cell) || !scalarEquals(before, cell.value)) report(cell)
      } else report(cell)
      for (const r of edges.get(cell) ?? []) {
        const d = indegree.get(r)! - 1
        indegree.set(r, d)
        if (d === 0) ready.push(r)
      }
    }
    if (done < affected.size) {
      for (const c of affected) {
        if ((indegree.get(c) ?? 0) > 0) {
          c.value = err('#CYCLE!', 'Circular reference')
          report(c)
        }
      }
    }
    for (const r of removed) changed.push(r)
    return changed
  }
}
