import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Hidden, Sizes, Workbook, loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import { distinct, passes, valueKey } from '../src'
import { Filters } from '../src/model'

const TABLE = [
  ['Region', 'Product', 'Qty'],
  ['East', 'Apple', '3'],
  ['West', 'Apple', '5'],
  ['East', 'Pear', '2'],
  ['West', 'Plum', '14'],
  ['North', '', '=C2+C3'],
]

function make(doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  return { wb, filters: wb.use(Filters), sizes: wb.use(Sizes), doc }
}

function seeded() {
  const t = make()
  loadSnapshot(t.wb)
  const s = t.wb.sheetIds[0]!
  t.wb.setCells(s, TABLE.flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
  t.filters.set(s, { r1: 0, c1: 0, r2: 5, c2: 2 })
  return { ...t, s }
}

/** Sheet row numbers (1-based) of the data rows still on screen. */
const shown = (t: { wb: Workbook; sizes: Sizes }, s: string, last = 6) => {
  const out: number[] = []
  for (let r = 0; r < last; r++) if (t.sizes.rowHeight(s, r) > 0) out.push(r + 1)
  return out
}

function pair() {
  const a = seeded()
  const b = make()
  const sync = () => {
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)))
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)))
  }
  sync()
  return { a, b, sync, s: a.s }
}

describe('criteria', () => {
  it('name values so that case and number formatting do not matter', () => {
    expect(valueKey('East')).toBe(valueKey('EAST'))
    expect(valueKey(1)).toBe(valueKey(1.0))
    expect(valueKey(1)).not.toBe(valueKey('1'))
    expect(valueKey(null)).toBe(valueKey(''))
  })

  it('apply the checklist and the condition together', () => {
    expect(passes('East', 'East', { hide: ['s:east'] })).toBe(false)
    expect(passes('West', 'West', { hide: ['s:east'] })).toBe(true)
    expect(passes(12, '12', { op: 'gt', a: '10' })).toBe(true)
    expect(passes(12, '12', { op: 'gt', a: '10', hide: ['n:12'] })).toBe(false)
    expect(passes('12', '12', { op: 'gt', a: '10' })).toBe(false) // text is not a number
    expect(passes(0.5, '50%', { op: 'eq', a: '50%' })).toBe(true)
    expect(passes(7, '7', { op: 'between', a: '10', b: '5' })).toBe(true)
    expect(passes(null, '', { op: 'empty' })).toBe(true)
    expect(passes('Apple pie', 'Apple pie', { op: 'contains', a: 'PIE' })).toBe(true)
    expect(passes('Apple', 'Apple', { op: 'neq', a: 'apple' })).toBe(false)
  })

  it('list distinct values with counts, numbers first and blanks last', () => {
    expect(distinct([3, 'b', null, 'A', 3, ''], ['3', 'b', '', 'A', '3', ''])).toEqual([
      { key: 'n:3', label: '3', count: 2 },
      { key: 's:a', label: 'A', count: 1 },
      { key: 's:b', label: 'b', count: 1 },
      { key: '', label: '(Blanks)', count: 2 },
    ])
  })
})

describe('a filter on a sheet', () => {
  it('hides the rows that fail, never the header, and shows them again when cleared', () => {
    const t = seeded()
    expect(shown(t, t.s)).toEqual([1, 2, 3, 4, 5, 6])
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    expect(shown(t, t.s)).toEqual([1, 2, 4, 6])
    expect(t.filters.counts(t.s)).toEqual({ shown: 3, total: 5 })
    // A second column narrows it further.
    t.filters.setCriterion(t.s, 2, { op: 'gt', a: '2' })
    expect(shown(t, t.s)).toEqual([1, 2, 6])
    t.filters.setCriterion(t.s, 0, null)
    expect(shown(t, t.s)).toEqual([1, 2, 3, 5, 6])
    t.filters.remove(t.s)
    expect(shown(t, t.s)).toEqual([1, 2, 3, 4, 5, 6])
    t.wb.undo()
    expect(shown(t, t.s)).toEqual([1, 2, 3, 5, 6])
  })

  it('follows the values: an edit, or a formula that depends on one, moves rows in and out', () => {
    const t = seeded()
    t.filters.setCriterion(t.s, 2, { op: 'gte', a: '8' })
    expect(shown(t, t.s)).toEqual([1, 5, 6]) // 14, and 3+5
    t.wb.setCellInput(t.s, 1, 2, '1') // C2: the formula row drops to 6
    expect(shown(t, t.s)).toEqual([1, 5])
    t.wb.setCellInput(t.s, 3, 2, '80')
    expect(shown(t, t.s)).toEqual([1, 4, 5])
  })

  it('leaves hidden rows in formulas', () => {
    const t = seeded()
    t.wb.setCellInput(t.s, 7, 2, '=SUM(C2:C5)')
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    expect(t.wb.getValue(t.s, 7, 2)).toBe(24)
  })

  it('lists every value of a column, whatever the other columns filter', () => {
    const t = seeded()
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    expect(t.filters.values(t.s, 1).map((v) => v.label)).toEqual(['Apple', 'Pear', 'Plum', '(Blanks)'])
    expect(t.filters.values(t.s, 2).map((v) => v.label)).toEqual(['2', '3', '5', '8', '14'])
  })

  it('keeps its range and its criteria on the right columns through inserts and deletes', () => {
    const t = seeded()
    t.filters.setCriterion(t.s, 2, { op: 'gt', a: '4' })
    t.wb.insertCols(t.s, 0, 1)
    t.wb.insertRows(t.s, 0, 2)
    const f = t.filters.get(t.s)!
    expect(f.range).toEqual({ r1: 2, c1: 1, r2: 7, c2: 3 })
    expect([...f.criteria.keys()]).toEqual([3])
    expect(shown(t, t.s, 8)).toEqual([1, 2, 3, 5, 7, 8])
    // Deleting the filtered column drops its criterion; deleting the header row promotes the next row.
    t.wb.deleteCols(t.s, 3, 1)
    expect(t.filters.get(t.s)!.criteria.size).toBe(0)
    expect(shown(t, t.s, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    t.wb.deleteRows(t.s, 2, 1)
    expect(t.filters.get(t.s)!.range).toEqual({ r1: 2, c1: 1, r2: 6, c2: 2 })
    t.wb.deleteRows(t.s, 2, 5)
    expect(t.filters.get(t.s)).toBeUndefined()
  })

  it('travels in the native file format', () => {
    const t = seeded()
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    t.filters.setCriterion(t.s, 2, { op: 'between', a: '1', b: '4' })
    const other = make()
    loadSnapshot(other.wb, jsonCodec.read!(jsonCodec.write!(toSnapshot(t.wb)), 'book.json'))
    const s = other.wb.sheetIds[0]!
    expect(other.filters.get(s)!.range).toEqual({ r1: 0, c1: 0, r2: 5, c2: 2 })
    expect(shown(other, s)).toEqual([1, 2, 4])
  })
})

describe('filters between replicas', () => {
  it('hide the same rows on both sides', () => {
    const { a, b, sync, s } = pair()
    a.filters.setCriterion(s, 0, { hide: ['s:east'] })
    sync()
    expect(shown(b, s)).toEqual(shown(a, s))
    expect(shown(b, s)).toEqual([1, 3, 5, 6])
  })

  it('combine criteria two people set on different columns at once', () => {
    const { a, b, sync, s } = pair()
    a.filters.setCriterion(s, 0, { hide: ['s:east'] })
    b.filters.setCriterion(s, 2, { op: 'lt', a: '10' })
    sync()
    for (const side of [a, b]) expect(shown(side, s)).toEqual([1, 3, 6])
  })

  it('re-evaluate when the other person changes a value', () => {
    const { a, b, sync, s } = pair()
    a.filters.setCriterion(s, 2, { op: 'gt', a: '4' })
    sync()
    b.wb.setCellInput(s, 3, 2, '40')
    sync()
    for (const side of [a, b]) expect(shown(side, s)).toEqual([1, 3, 4, 5, 6])
  })
})

describe('rows and columns hidden by hand', () => {
  it('take no room, stay in formulas, and come back', () => {
    const t = seeded()
    const hidden = t.wb.use(Hidden)
    t.wb.setCellInput(t.s, 7, 2, '=SUM(C2:C5)')
    hidden.set(t.s, 'rows', 1, 2, true)
    hidden.set(t.s, 'cols', 1, 1, true)
    expect(shown(t, t.s)).toEqual([1, 4, 5, 6])
    expect(t.sizes.colWidth(t.s, 1)).toBe(0)
    expect(t.wb.getValue(t.s, 7, 2)).toBe(24)
    expect(hidden.list(t.s, 'rows')).toEqual([1, 2])
    t.wb.insertRows(t.s, 0, 1)
    expect(hidden.list(t.s, 'rows')).toEqual([2, 3])
    hidden.set(t.s, 'rows', 0, 10, false)
    expect(hidden.list(t.s, 'rows')).toEqual([])
    t.wb.undo()
    expect(hidden.list(t.s, 'rows')).toEqual([2, 3])
  })

  it('add up with a filter: a row is shown only when neither hides it', () => {
    const t = seeded()
    t.wb.use(Hidden).set(t.s, 'rows', 1, 1, true)
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    expect(shown(t, t.s)).toEqual([1, 4, 6])
    t.filters.remove(t.s)
    expect(shown(t, t.s)).toEqual([1, 3, 4, 5, 6])
  })

  it('are read from and written to files', () => {
    const t = seeded()
    t.wb.use(Hidden).set(t.s, 'rows', 2, 1, true)
    t.wb.use(Hidden).set(t.s, 'cols', 0, 1, true)
    const snap = toSnapshot(t.wb)
    expect(snap.sheets[0]).toMatchObject({ hiddenRows: [2], hiddenCols: [0] })
    const other = make()
    loadSnapshot(other.wb, snap)
    expect(other.wb.use(Hidden).list(other.wb.sheetIds[0]!, 'rows')).toEqual([2])
    expect(other.sizes.colWidth(other.wb.sheetIds[0]!, 0)).toBe(0)
  })
})
describe('SUBTOTAL over a filtered and hidden range', () => {
  const totals = (t: ReturnType<typeof seeded>) => [t.wb.getValue(t.s, 8, 2), t.wb.getValue(t.s, 9, 2), t.wb.getValue(t.s, 10, 2)]
  function withTotals() {
    const t = seeded()
    t.wb.setCells(t.s, [
      { row: 8, col: 2, input: '=SUBTOTAL(9,C2:C6)' },
      { row: 9, col: 2, input: '=SUBTOTAL(109,C2:C6)' },
      { row: 10, col: 2, input: '=SUM(C2:C6)' },
    ])
    return t
  }

  it('follows the filter: the total is of the rows on screen', () => {
    const t = withTotals()
    expect(totals(t)).toEqual([32, 32, 32]) // 3 + 5 + 2 + 14 + 8
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    expect(totals(t)).toEqual([13, 13, 32]) // East 3, East 2, North 8
    t.filters.setCriterion(t.s, 0, null)
    expect(totals(t)).toEqual([32, 32, 32])
    t.filters.setCriterion(t.s, 2, { op: 'gt', a: '4' })
    expect(totals(t)).toEqual([27, 27, 32])
    t.filters.remove(t.s)
    expect(totals(t)).toEqual([32, 32, 32])
    t.wb.undo()
    expect(totals(t)).toEqual([27, 27, 32])
  })

  it('re-totals when an edit moves a row in or out of the filter', () => {
    const t = withTotals()
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    t.wb.setCellInput(t.s, 2, 0, 'East') // was West, qty 5
    expect(totals(t)).toEqual([18, 18, 32])
  })

  it('counts rows hidden by hand in the plain code and leaves them out of the 100-series', () => {
    const t = withTotals()
    t.wb.use(Hidden).set(t.s, 'rows', 1, 2, true) // rows 2 and 3: qty 3 and 5
    expect(totals(t)).toEqual([32, 24, 32])
    t.filters.setCriterion(t.s, 0, { hide: ['s:north'] }) // also filter out the formula row (8)
    expect(totals(t)).toEqual([24, 16, 32])
    t.wb.use(Hidden).set(t.s, 'rows', 0, 20, false)
    expect(totals(t)).toEqual([24, 24, 32])
  })

  it('keeps the right rows out after rows are inserted above the filter', () => {
    const t = withTotals()
    t.filters.setCriterion(t.s, 0, { hide: ['s:west'] })
    t.wb.use(Hidden).set(t.s, 'rows', 1, 1, true)
    t.wb.insertRows(t.s, 0, 3)
    expect([t.wb.getValue(t.s, 11, 2), t.wb.getValue(t.s, 12, 2), t.wb.getValue(t.s, 13, 2)]).toEqual([13, 10, 32])
  })

  it('gives the same totals on a second replica, which works the hidden rows out itself', () => {
    const { a, b, sync, s } = pair()
    a.wb.setCellInput(s, 8, 2, '=SUBTOTAL(109,C2:C6)')
    a.filters.setCriterion(s, 0, { hide: ['s:west'] })
    b.wb.use(Hidden).set(s, 'rows', 1, 1, true)
    sync()
    for (const side of [a, b]) expect(side.wb.getValue(s, 8, 2)).toBe(10) // East 2 and North 8
  })
})
