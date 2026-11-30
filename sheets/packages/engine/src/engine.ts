import { FormulaSyntaxError, MAX_COLS, MAX_ROWS, err, scalarEquals, type CalcEngine, type CellAddress, type CellInput, type RangePos, type Scalar } from '@ysheet/core'
import { evaluateCell, type EvalContext, type FnRegistry, type SheetView } from './eval'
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
}

export class Engine implements CalcEngine {
  private sheets = new Map<string, Sheet>()
  private byName = new Map<string, Sheet>()
  private deps = new Map<string, DepIndex>()
  private names = new Map<string, Node>()
  private nameReaders = new Map<string, Set<Cell>>()
  private dirty = new Set<Cell>()
  private volatile = new Set<Cell>()
  /** Cells removed since the last recalc, reported so views can clear them. */
  private removed: CellAddress[] = []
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
      this.removed.push({ sheet: id, row: c.row, col: c.col })
    }
    sheet.cells.clear()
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
      if (!cell) return
      this.unlink(cell)
      this.volatile.delete(cell)
      sheet.cells.delete(k)
      cell.value = null
      delete cell.ast
      this.dirty.add(cell) // still propagates to readers; dropped after recalc
      this.removed.push({ sheet: sheetId, row, col })
      return
    }
    if (!cell) {
      cell = { sheet, row, col, value: null }
      sheet.cells.set(k, cell)
      if (row > sheet.maxRow) sheet.maxRow = row
      if (col > sheet.maxCol) sheet.maxCol = col
    }
    this.unlink(cell)
    this.volatile.delete(cell)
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

  /**
   * Bring every value up to date and report what changed.
   *
   * 1. Flood from the edited cells along reader edges to find the affected set.
   * 2. Order it topologically (Kahn) so each formula runs once, after its inputs.
   * 3. Whatever cannot be ordered sits on, or downstream of, a cycle.
   */
  recalc(): CellAddress[] {
    const seeds = new Set<Cell>(this.dirty)
    for (const c of this.volatile) seeds.add(c)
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
        cell.value = evaluateCell(cell.ast, this.context(cell.sheet, cell.row, cell.col), this.fns)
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
