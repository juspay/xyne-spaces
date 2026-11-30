import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec, parseA1, type Scalar } from '@xyne-sheets/core'
import { ENGINES } from '../../engine/test/engines'
import { Clipboard, Workbook, findCells, loadSnapshot, toSnapshot } from '../src'

/**
 * Array formulas as the workbook sees them. The engine fills cells in; the
 * kernel has to treat them as content that nobody stored. Runs on both engines.
 */
describe.each(ENGINES)('array formulas in a workbook (%s engine)', (_name, makeEngine) => {
  function make(doc = new Y.Doc()) {
    const wb = new Workbook(doc, { engine: makeEngine() })
    const s = () => wb.sheetIds[0]!
    const set = (a1: string, input: string) => wb.setCellInput(s(), parseA1(a1)!.row, parseA1(a1)!.col, input)
    const val = (a1: string): Scalar => wb.getValue(s(), parseA1(a1)!.row, parseA1(a1)!.col)
    const vals = (...cells: string[]) => cells.map(val)
    const filled = (a1: string) => wb.isFilled(s(), parseA1(a1)!.row, parseA1(a1)!.col)
    return { wb, doc, s, set, val, vals, filled }
  }
  function seeded() {
    const t = make()
    loadSnapshot(t.wb)
    return t
  }

  it('fill cells that count as content but hold nothing of their own', () => {
    const t = seeded()
    t.set('B2', '=SEQUENCE(3,2)')
    expect(t.vals('B2', 'C2', 'B4', 'C4')).toEqual([1, 2, 5, 6])
    expect(t.filled('B2')).toBe(false) // the formula's own cell is ordinary content
    expect(t.filled('C3')).toBe(true)
    expect(t.wb.getInput(t.s(), 2, 2)).toBe('4')
    expect(t.wb.getFormula(t.s(), 2, 2)).toBeUndefined()
    expect(t.wb.usedRange(t.s())).toEqual({ rows: 4, cols: 3 })
    expect(findCells(t.wb, t.s(), '6').map((m) => [m.row, m.col])).toEqual([[3, 2]])
  })

  it('are not saved: a file carries the formula, and loading it fills the cells in again', () => {
    const t = seeded()
    t.set('A1', '=SEQUENCE(2,2)')
    const snap = toSnapshot(t.wb)
    expect(snap.sheets[0]!.cells).toEqual([{ row: 0, col: 0, value: 1, formula: 'SEQUENCE(2,2)' }])
    const other = make()
    loadSnapshot(other.wb, jsonCodec.read!(jsonCodec.write!(snap), 'book.json'))
    expect(other.vals('A1', 'B1', 'A2', 'B2')).toEqual([1, 2, 3, 4])
    expect(other.filled('B2')).toBe(true)
  })

  it('are blocked by typing into them, and come back when that is cleared or undone', () => {
    const t = seeded()
    t.set('A1', '=SEQUENCE(3)')
    t.set('A2', 'mine')
    expect(t.val('A1')).toMatchObject({ error: '#SPILL!' })
    expect(t.vals('A2', 'A3')).toEqual(['mine', null])
    expect(t.filled('A3')).toBe(false)
    t.wb.undo()
    expect(t.vals('A1', 'A2', 'A3')).toEqual([1, 2, 3])
    expect(t.filled('A2')).toBe(true)
    t.set('A3', 'x')
    t.wb.clearRange(t.s(), { r1: 2, c1: 0, r2: 2, c2: 0 })
    expect(t.vals('A1', 'A2', 'A3')).toEqual([1, 2, 3])
  })

  it('move with their formula when rows and columns are inserted, and re-flow around what is there', () => {
    const t = seeded()
    t.wb.setCells(t.s(), ['3', '1', '2'].map((input, row) => ({ row, col: 0, input })))
    t.set('C1', '=SORT(A1:A3)')
    expect(t.vals('C1', 'C2', 'C3')).toEqual([1, 2, 3])
    t.wb.insertRows(t.s(), 0, 2)
    t.wb.insertCols(t.s(), 0, 1)
    expect(t.wb.getFormula(t.s(), 2, 3)).toBe('SORT(B3:B5)')
    expect(t.vals('D3', 'D4', 'D5')).toEqual([1, 2, 3])
    expect(t.vals('C1', 'C2', 'C3')).toEqual([null, null, null])
    expect(t.filled('D4')).toBe(true)
    expect(t.filled('C2')).toBe(false)
    // A row inserted inside the source range grows the array.
    t.wb.insertRows(t.s(), 3, 1)
    t.set('B4', '0')
    expect(t.vals('D3', 'D4', 'D5', 'D6')).toEqual([0, 1, 2, 3])
  })

  it('copy as values, so pasting them elsewhere gives plain numbers', () => {
    const t = seeded()
    t.set('A1', '=SEQUENCE(1,3)')
    const clip = t.wb.use(Clipboard)
    clip.paste(t.s(), 4, 0, clip.copy(t.s(), { r1: 0, c1: 1, r2: 0, c2: 2 }))
    expect(t.vals('A5', 'B5')).toEqual([2, 3])
    expect(t.wb.getFormula(t.s(), 4, 0)).toBeUndefined()
  })

  it('show the same cells on a second replica, which computes them itself', () => {
    const a = seeded()
    const b = make()
    const sync = () => {
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)))
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)))
    }
    a.wb.setCells(a.s(), [['x', '5'], ['y', '12'], ['z', '20']].flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
    a.set('D1', '=FILTER(A1:B3,B1:B3>10)')
    sync()
    expect(b.vals('D1', 'E1', 'D2', 'E2')).toEqual(['y', 12, 'z', 20])
    // Only the formula travelled: nothing is stored where the array landed.
    expect(b.wb.getContent(b.s(), 1, 4)).toEqual({ value: 20 })
    expect(b.filled('E2')).toBe(true)

    // One person types into the array's path while the other changes its input.
    a.set('D2', 'blocker')
    b.set('B1', '99')
    sync()
    for (const side of [a, b]) {
      expect(side.val('D1')).toMatchObject({ error: '#SPILL!' })
      expect(side.val('D2')).toBe('blocker')
      expect(side.val('E1')).toBeNull()
    }
    a.wb.clearRange(a.s(), { r1: 1, c1: 3, r2: 1, c2: 3 })
    sync()
    for (const side of [a, b]) expect(side.vals('D1', 'E1', 'D2', 'D3', 'E3')).toEqual(['x', 99, 'y', 'z', 20])
  })
})
