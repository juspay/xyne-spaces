import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec, type Scalar } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Workbook, loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import { chartData, detectLayout, niceScale, shortNumber } from '../src'
import { Charts } from '../src/model'

const TABLE = [
  ['Month', 'North', 'South'],
  ['Jan', '10', '4'],
  ['Feb', '20', '8'],
  ['Mar', '30', '16'],
]

function make(doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  const charts = wb.use(Charts)
  return { wb, charts, doc }
}

function seeded() {
  const t = make()
  loadSnapshot(t.wb)
  const s = t.wb.sheetIds[0]!
  t.wb.setCells(s, TABLE.flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
  return { ...t, s }
}

/** Two replicas that exchange updates only when told to. */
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

describe('chart computation', () => {
  it('reads a header row and a label column the way a person would', () => {
    const cells: Scalar[][] = [
      ['Month', 'North', 'South'],
      ['Jan', 10, 4],
      ['Feb', 20, null],
    ]
    expect(detectLayout(cells)).toEqual({ headers: true, labels: true })
    expect(chartData(cells, { headers: true, labels: true })).toEqual({
      categories: ['Jan', 'Feb'],
      series: [
        { name: 'North', values: [10, 20] },
        { name: 'South', values: [4, null] },
      ],
    })
  })

  it('treats a block of plain numbers as series without labels', () => {
    const cells: Scalar[][] = [
      [1, 2],
      [3, 4],
    ]
    expect(detectLayout(cells)).toEqual({ headers: false, labels: false })
    const d = chartData(cells, { headers: false, labels: false })
    expect(d.categories).toEqual(['1', '2'])
    expect(d.series.map((s) => s.name)).toEqual(['Series 1', 'Series 2'])
  })

  it('skips text and errors instead of plotting them as zero', () => {
    const d = chartData([['x'], [{ error: '#DIV/0!' }], [5]], { headers: false, labels: false })
    expect(d.series[0]!.values).toEqual([null, null, 5])
  })

  it('picks round axis limits', () => {
    expect(niceScale(3, 97)).toEqual({ min: 0, max: 100, ticks: [0, 20, 40, 60, 80, 100] })
    expect(niceScale(-12, 30).ticks).toContain(0)
    expect(niceScale(0.12, 0.47).ticks.every((t) => Number.isFinite(t) && String(t).length < 6)).toBe(true)
    expect(niceScale(5, 5).min).toBeLessThan(5)
    expect(shortNumber(1500000)).toBe('1.5M')
  })
})

describe('charts in a workbook', () => {
  it('draw the values the engine computed, and follow an edit', () => {
    const { wb, charts, s } = seeded()
    const id = charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    expect(charts.get(id)!.options).toMatchObject({ headers: true, labels: true })
    expect(charts.data(id)!.series[0]).toEqual({ name: 'North', values: [10, 20, 30] })
    wb.setCellInput(s, 1, 1, '=B3*2')
    expect(charts.data(id)!.series[0]!.values).toEqual([40, 20, 30])
    // A cell that feeds the source through a formula.
    wb.setCellInput(s, 2, 1, '5')
    expect(charts.data(id)!.series[0]!.values).toEqual([10, 5, 30])
  })

  it('reuses the series until the source changes', () => {
    const { wb, charts, s } = seeded()
    const id = charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    const first = charts.data(id)
    wb.setCellInput(s, 20, 20, 'elsewhere')
    expect(charts.data(id)).toBe(first)
    wb.setCellInput(s, 3, 2, '99')
    expect(charts.data(id)).not.toBe(first)
  })

  it('keep their data and their place when rows and columns are inserted', () => {
    const { wb, charts, s } = seeded()
    const id = charts.add(s, 5, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    wb.insertRows(s, 0, 2)
    wb.insertCols(s, 0, 1)
    const c = charts.get(id)!
    expect(c.source!.range).toEqual({ r1: 2, c1: 1, r2: 5, c2: 3 })
    expect(c.anchor).toMatchObject({ row: 7, col: 5 })
    expect(charts.data(id)!.categories).toEqual(['Jan', 'Feb', 'Mar'])
    // A row inserted inside the source becomes part of it.
    wb.insertRows(s, 4, 1)
    expect(charts.get(id)!.source!.range.r2).toBe(6)
  })

  it('shrink with deleted rows, and lose their data only when all of it goes', () => {
    const { wb, charts, s } = seeded()
    const id = charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    wb.deleteRows(s, 3, 1)
    expect(charts.get(id)!.source!.range).toEqual({ r1: 0, c1: 0, r2: 2, c2: 2 })
    expect(charts.data(id)!.categories).toEqual(['Jan', 'Feb'])
    wb.deleteRows(s, 0, 1)
    expect(charts.data(id)!.categories.length).toBe(charts.get(id)!.source!.range.r2 + (charts.get(id)!.options.headers ? 0 : 1))
    wb.deleteRows(s, 0, 2)
    expect(charts.get(id)!.source).toBeNull()
    expect(charts.data(id)).toBeNull()
    wb.undo()
    expect(charts.get(id)!.source).not.toBeNull()
  })

  it('move to the next row when the one they hang from is deleted', () => {
    const { wb, charts, s } = seeded()
    const id = charts.add(s, 6, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 }, { anchor: { row: 6, col: 4, dx: 5, dy: 7 } })
    wb.deleteRows(s, 6, 2)
    expect(charts.get(id)!.anchor).toEqual({ row: 6, col: 4, dx: 5, dy: 0 })
    wb.deleteCols(s, 4, 1)
    expect(charts.get(id)!.anchor).toEqual({ row: 6, col: 4, dx: 0, dy: 0 })
  })

  it('go with their sheet, and survive losing the sheet their data was on', () => {
    const { wb, charts, s } = seeded()
    const other = wb.addSheet('Other')
    const onOther = charts.add(other, 0, 0, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    const onFirst = charts.add(s, 0, 4, other, { r1: 0, c1: 0, r2: 1, c2: 1 })
    wb.removeSheet(other)
    expect(charts.get(onOther)).toBeUndefined()
    expect(charts.get(onFirst)!.source).toBeNull()
    expect(charts.list()).toHaveLength(1)
  })

  it('are one undo step to create and one to delete', () => {
    const { wb, charts, s } = seeded()
    const id = charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 }, { title: 'Sales' })
    charts.update(id, { type: 'line' })
    wb.undo()
    expect(charts.get(id)!.type).toBe('column')
    wb.undo()
    expect(charts.list()).toEqual([])
    wb.redo()
    expect(charts.get(id)!.title).toBe('Sales')
    charts.remove(id)
    expect(charts.list()).toEqual([])
    wb.undo()
    expect(charts.get(id)!.title).toBe('Sales')
  })

  it('travel in the native file format', () => {
    const { wb, charts, s } = seeded()
    wb.addSheet('Second')
    charts.add(wb.sheetIds[1]!, 2, 1, s, { r1: 0, c1: 0, r2: 3, c2: 2 }, { type: 'pie', title: 'Share', width: 300, height: 200, anchor: { row: 2, col: 1, dx: 3, dy: 4 } })
    const other = make()
    loadSnapshot(other.wb, jsonCodec.read!(jsonCodec.write!(toSnapshot(wb)), 'book.json'))
    const [c] = other.charts.list()
    expect(c).toMatchObject({ type: 'pie', title: 'Share', width: 300, height: 200, anchor: { row: 2, col: 1, dx: 3, dy: 4 }, options: { headers: true, labels: true, stacked: false } })
    expect(c!.sheetId).toBe(other.wb.sheetIds[1])
    expect(other.charts.data(c!.id)!.series[1]).toEqual({ name: 'South', values: [4, 8, 16] })
  })
})

describe('charts between replicas', () => {
  it('appear on the other side with the same data', () => {
    const { a, b, sync, s } = pair()
    const id = a.charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    sync()
    expect(b.charts.get(id)).toEqual(a.charts.get(id))
    expect(b.charts.data(id)).toEqual(a.charts.data(id))
    b.wb.setCellInput(s, 1, 1, '100')
    sync()
    expect(a.charts.data(id)!.series[0]!.values[0]).toBe(100)
  })

  it('keep both edits when one person moves a chart and another restyles it', () => {
    const { a, b, sync, s } = pair()
    const id = a.charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    sync()
    a.charts.update(id, { anchor: { row: 9, col: 1, dx: 2, dy: 3 }, width: 333 })
    b.charts.update(id, { type: 'area', title: 'Trend', options: { stacked: true } })
    sync()
    for (const side of [a, b]) {
      expect(side.charts.get(id)).toMatchObject({ type: 'area', title: 'Trend', width: 333, anchor: { row: 9, col: 1, dx: 2, dy: 3 }, options: { stacked: true, headers: true } })
    }
  })

  it('stay on their data when someone inserts rows above while the chart is being made', () => {
    const { a, b, sync, s } = pair()
    const id = a.charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    b.wb.insertRows(s, 0, 3)
    sync()
    for (const side of [a, b]) {
      expect(side.charts.get(id)!.source!.range).toEqual({ r1: 3, c1: 0, r2: 6, c2: 2 })
      expect(side.charts.data(id)!.categories).toEqual(['Jan', 'Feb', 'Mar'])
    }
  })

  it('stay deleted when one person deletes a chart another is editing', () => {
    const { a, b, sync, s } = pair()
    const id = a.charts.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 2 })
    sync()
    a.charts.remove(id)
    b.charts.update(id, { title: 'Too late', type: 'bar' })
    sync()
    expect(a.charts.list()).toEqual([])
    expect(b.charts.list()).toEqual([])
    expect(a.charts.data(id)).toBeNull()
  })
})
