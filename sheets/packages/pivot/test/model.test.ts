import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { parseA1, type Scalar } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Formatting, Workbook, loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import { Pivots } from '../src/model'

function make(doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  const pivots = wb.use(Pivots)
  const sheet = () => wb.sheetIds[0]!
  const set = (a1: string, input: string) => {
    const p = parseA1(a1)!
    wb.setCellInput(sheet(), p.row, p.col, input)
  }
  const val = (a1: string): Scalar => {
    const p = parseA1(a1)!
    return wb.getValue(sheet(), p.row, p.col)
  }
  return { wb, doc, pivots, set, val, sheet }
}

function pair() {
  const a = make()
  loadSnapshot(a.wb)
  const b = make()
  const sync = () => {
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)))
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)))
  }
  sync()
  return { a, b, sync }
}

describe('pivot tables', () => {
  function sales() {
    const t = make()
    loadSnapshot(t.wb)
    const rows = [['Region', 'Product', 'Qty'], ['East', 'Apple', '3'], ['West', 'Apple', '5'], ['East', 'Pear', '2']]
    t.wb.setCells(t.sheet(), rows.flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
    const out = t.wb.addSheet('Pivot')
    const f = (i: number) => t.wb.colId(t.sheet(), i)!
    const id = t.pivots.add(out, 0, 0, t.sheet(), { r1: 0, c1: 0, r2: 3, c2: 2 }, { rows: [f(0)], values: [{ field: f(2), agg: 'sum' }] })
    const grid = (h: number, w: number) => Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => t.wb.getValue(out, r, c)))
    return { ...t, out, id, f, grid }
  }

  it('computes, and recomputes when the source changes', () => {
    const t = sales()
    expect(t.grid(4, 2)).toEqual([['Region', 'Sum of Qty'], ['East', 5], ['West', 5], ['Grand Total', 10]])
    t.set('C2', '30')
    expect(t.grid(4, 2)[1]).toEqual(['East', 32])
    t.set('A4', 'North') // a new group appears: the table grows
    expect(t.grid(5, 2)).toEqual([['Region', 'Sum of Qty'], ['East', 30], ['North', 2], ['West', 5], ['Grand Total', 37]])
    expect(t.wb.isDerived(t.out, 4, 0)).toBe(true)
    expect(t.wb.use(Formatting).getStyle(t.out, 0, 0)).toMatchObject({ bold: true })
  })

  it('feeds formulas, follows structural edits and is reconfigurable', () => {
    const t = sales()
    t.wb.setCellInput(t.out, 0, 5, '=B4*2')
    expect(t.wb.getValue(t.out, 0, 5)).toBe(20)
    t.wb.insertCols(t.sheet(), 1, 1) // Qty moves from C to D; the pivot still finds it
    t.wb.insertRows(t.sheet(), 0, 2)
    expect(t.grid(4, 2)[3]).toEqual(['Grand Total', 10])
    t.pivots.update(t.id, { rows: [t.f(1 + 1)], values: [{ field: t.f(2 + 1), agg: 'max' }] })
    expect(t.grid(4, 2)).toEqual([['Product', 'Max of Qty'], ['Apple', 5], ['Pear', 2], ['Grand Total', 5]])
    expect(t.wb.getValue(t.out, 0, 5)).toBe(10)
    expect(t.pivots.get(t.id)!.fields.map((f) => f.name)).toEqual(['Region', 'Column 2', 'Product', 'Qty'])
  })

  it('shrinks, and gives back the cells it covered when removed', () => {
    const t = sales()
    t.wb.setCellInput(t.out, 3, 0, 'underneath')
    expect(t.wb.getValue(t.out, 3, 0)).toBe('Grand Total')
    t.pivots.update(t.id, { filters: [{ field: t.f(0), exclude: ['swest'] }] })
    expect(t.grid(4, 2)).toEqual([['Region', 'Sum of Qty'], ['East', 5], ['Grand Total', 5], ['underneath', null]])
    t.pivots.remove(t.id)
    expect(t.grid(4, 2)).toEqual([[null, null], [null, null], [null, null], ['underneath', null]])
    t.wb.undo()
    expect(t.grid(2, 2)[1]).toEqual(['East', 5])
  })

  it('survives export and import in the native format', () => {
    const t = sales()
    const other = make()
    loadSnapshot(other.wb, JSON.parse(JSON.stringify(toSnapshot(t.wb))))
    const out = other.wb.sheetIds[1]!
    expect(other.pivots.list()).toHaveLength(1)
    other.set('C2', '30') // still live: it is a pivot again, not pasted values
    expect([other.wb.getValue(out, 1, 0), other.wb.getValue(out, 1, 1)]).toEqual(['East', 32])
  })

  it('syncs its definition, not its output', () => {
    const { a, b, sync } = pair()
    a.wb.setCells(a.sheet(), [['k', 'v'], ['x', '1'], ['y', '2']].flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
    a.pivots.add(a.sheet(), 0, 4, a.sheet(), { r1: 0, c1: 0, r2: 2, c2: 1 }, { rows: [a.wb.colId(a.sheet(), 0)!], values: [{ field: a.wb.colId(a.sheet(), 1)!, agg: 'sum' }] })
    sync()
    b.set('B2', '10') // edited on the replica that did not create the pivot
    expect(b.val('F2')).toBe(10)
    sync()
    expect(a.val('F2')).toBe(10)
    expect(a.val('F4')).toBe(12)
    expect(toSnapshot(a.wb)).toEqual(toSnapshot(b.wb))
  })
})

