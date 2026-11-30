import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec, type Scalar } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Formatting, Workbook, loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import { applyRule, mix } from '../src'
import { ConditionalFormats } from '../src/model'

const TABLE = [
  ['Name', 'Score'],
  ['Ann', '10'],
  ['Bob', '25'],
  ['Cy', '40'],
  ['Di', '25'],
]

function make(doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  return { wb, rules: wb.use(ConditionalFormats), fmt: wb.use(Formatting), doc }
}

function seeded() {
  const t = make()
  loadSnapshot(t.wb)
  const s = t.wb.sheetIds[0]!
  t.wb.setCells(s, TABLE.flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
  return { ...t, s }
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

const SCORES = { r1: 1, c1: 1, r2: 4, c2: 1 }
const fills = (t: { fmt: Formatting }, s: string, col = 1, rows = [1, 2, 3, 4]) => rows.map((r) => t.fmt.getStyle(s, r, col)?.fill)
const text = (cells: Scalar[][]) => (r: number, c: number) => String(cells[r]![c] ?? '')

describe('rule computation', () => {
  it('colours a scale from lowest to highest, skipping text', () => {
    const cells: Scalar[][] = [[0], ['n/a'], [50], [100]]
    const out = applyRule({ kind: 'scale', min: '#000000', max: '#ffffff' }, cells, text(cells))
    expect(out.map((l) => l[0]?.fill)).toEqual(['#000000', undefined, '#808080', '#ffffff'])
    expect(mix('#ff0000', '#0000ff', 0.5)).toBe('#800080')
  })

  it('marks every occurrence of a duplicate, ignoring case and blanks', () => {
    const cells: Scalar[][] = [['a'], ['A'], [null], [null], [1], ['1']]
    const out = applyRule({ kind: 'duplicate', style: { bold: true } }, cells, text(cells))
    expect(out.map((l) => l[0] !== undefined)).toEqual([true, true, false, false, false, false])
  })

  it('takes the top n and includes ties with the n-th', () => {
    const cells: Scalar[][] = [[5], [9], [9], [1], ['x']]
    const top = applyRule({ kind: 'top', n: 1, style: { bold: true } }, cells, text(cells))
    expect(top.map((l) => l[0] !== undefined)).toEqual([false, true, true, false, false])
    const bottom = applyRule({ kind: 'top', n: 2, bottom: true, style: { bold: true } }, cells, text(cells))
    expect(bottom.map((l) => l[0] !== undefined)).toEqual([true, false, false, true, false])
  })
})

describe('conditional formatting on a sheet', () => {
  it('formats the cells that pass and follows the values', () => {
    const t = seeded()
    t.rules.add(t.s, SCORES, { kind: 'cell', condition: { op: 'gte', a: '25' }, style: { fill: '#b7e1cd' } })
    expect(fills(t, t.s)).toEqual([undefined, '#b7e1cd', '#b7e1cd', '#b7e1cd'])
    t.wb.setCellInput(t.s, 1, 1, '=B3*2')
    expect(fills(t, t.s)).toEqual(['#b7e1cd', '#b7e1cd', '#b7e1cd', '#b7e1cd'])
    t.wb.setCellInput(t.s, 2, 1, '1') // B3: B2 follows through its formula
    expect(fills(t, t.s)).toEqual([undefined, undefined, '#b7e1cd', '#b7e1cd'])
  })

  it('lays its style over the cell\'s own, attribute by attribute, without storing it', () => {
    const t = seeded()
    t.fmt.setStyle(t.s, SCORES, { fill: '#eeeeee', italic: true })
    t.rules.add(t.s, SCORES, { kind: 'cell', condition: { op: 'gt', a: '30' }, style: { fill: '#f4c7c3', bold: true } })
    expect(t.fmt.getStyle(t.s, 3, 1)).toEqual({ fill: '#f4c7c3', italic: true, bold: true })
    expect(t.fmt.getStyle(t.s, 1, 1)).toEqual({ fill: '#eeeeee', italic: true })
    // What files carry is the cell's own formatting; the rule is saved separately.
    expect(t.fmt.baseStyle(t.s, 3, 1)).toEqual({ fill: '#eeeeee', italic: true })
    const snap = toSnapshot(t.wb)
    expect(snap.styles).toEqual([{ fill: '#eeeeee', italic: true }])
  })

  it('lets the first rule win where two set the same attribute, and reordering swaps them', () => {
    const t = seeded()
    const first = t.rules.add(t.s, SCORES, { kind: 'cell', condition: { op: 'gt', a: '20' }, style: { fill: '#aaaaaa' } })
    const second = t.rules.add(t.s, SCORES, { kind: 'cell', condition: { op: 'gt', a: '30' }, style: { fill: '#bbbbbb', bold: true } })
    expect(t.fmt.getStyle(t.s, 3, 1)).toEqual({ fill: '#aaaaaa', bold: true })
    t.rules.move(second, -1)
    expect(t.rules.list(t.s).map((r) => r.id)).toEqual([second, first])
    expect(t.fmt.getStyle(t.s, 3, 1)).toEqual({ fill: '#bbbbbb', bold: true })
    t.wb.undo()
    expect(t.fmt.getStyle(t.s, 3, 1)!.fill).toBe('#aaaaaa')
  })

  it('evaluates a custom formula for each cell, shifting relative references', () => {
    const t = seeded()
    // Highlight the whole row when its score is above the first row's.
    t.rules.add(t.s, { r1: 1, c1: 0, r2: 4, c2: 1 }, { kind: 'formula', formula: '$B2>$B$2', style: { fill: '#fff2cc' } })
    expect(fills(t, t.s, 0)).toEqual([undefined, '#fff2cc', '#fff2cc', '#fff2cc'])
    expect(fills(t, t.s, 1)).toEqual([undefined, '#fff2cc', '#fff2cc', '#fff2cc'])
    t.wb.setCellInput(t.s, 1, 1, '30')
    expect(fills(t, t.s, 0)).toEqual([undefined, undefined, '#fff2cc', undefined])
  })

  it('keeps its range and its formula on the same cells through inserts, and shrinks with deletes', () => {
    const t = seeded()
    const id = t.rules.add(t.s, { r1: 1, c1: 0, r2: 4, c2: 1 }, { kind: 'formula', formula: '$B2>$B$2', style: { fill: '#fff2cc' } })
    t.wb.insertRows(t.s, 0, 2)
    t.wb.insertCols(t.s, 0, 1)
    const [r] = t.rules.list(t.s)
    expect(r!.range).toEqual({ r1: 3, c1: 1, r2: 6, c2: 2 })
    expect(r!.rule).toMatchObject({ kind: 'formula', formula: '$C4>$C$4' })
    expect(fills(t, t.s, 1, [3, 4, 5, 6])).toEqual([undefined, '#fff2cc', '#fff2cc', '#fff2cc'])
    t.wb.deleteRows(t.s, 5, 2)
    expect(t.rules.list(t.s)[0]!.range).toEqual({ r1: 3, c1: 1, r2: 4, c2: 2 })
    t.wb.deleteRows(t.s, 3, 2)
    expect(t.rules.list(t.s)).toEqual([])
    t.wb.undo()
    expect(t.rules.list(t.s)[0]!.id).toBe(id)
  })

  it('can be edited and removed, each as one undo step', () => {
    const t = seeded()
    const id = t.rules.add(t.s, SCORES, { kind: 'top', n: 1, style: { fill: '#b7e1cd' } })
    expect(fills(t, t.s)).toEqual([undefined, undefined, '#b7e1cd', undefined])
    t.rules.update(id, { rule: { kind: 'duplicate', style: { fill: '#f4c7c3' } }, range: { r1: 1, c1: 1, r2: 4, c2: 1 } })
    expect(fills(t, t.s)).toEqual([undefined, '#f4c7c3', undefined, '#f4c7c3'])
    t.rules.remove(id)
    expect(fills(t, t.s)).toEqual([undefined, undefined, undefined, undefined])
    t.wb.undo()
    t.wb.undo()
    expect(fills(t, t.s)).toEqual([undefined, undefined, '#b7e1cd', undefined])
  })

  it('travels in the native file format, formula and all', () => {
    const t = seeded()
    t.rules.add(t.s, SCORES, { kind: 'scale', min: '#ffffff', max: '#57bb8a' })
    t.rules.add(t.s, { r1: 1, c1: 0, r2: 4, c2: 0 }, { kind: 'formula', formula: '$B2>=25', style: { bold: true } })
    const other = make()
    loadSnapshot(other.wb, jsonCodec.read!(jsonCodec.write!(toSnapshot(t.wb)), 'book.json'))
    const s = other.wb.sheetIds[0]!
    expect(other.rules.list(s).map((r) => r.rule)).toEqual(t.rules.list(t.s).map((r) => r.rule))
    expect(fills(other, s)).toEqual(['#ffffff', '#abddc5', '#57bb8a', '#abddc5'])
    expect([1, 2, 3, 4].map((r) => other.fmt.getStyle(s, r, 0)?.bold)).toEqual([undefined, true, true, true])
  })
})

describe('conditional formatting between replicas', () => {
  it('shows the same formatting on both sides and follows the other person\'s edits', () => {
    const { a, b, sync, s } = pair()
    a.rules.add(s, SCORES, { kind: 'cell', condition: { op: 'lt', a: '20' }, style: { fill: '#f4c7c3' } })
    sync()
    expect(fills(b, s)).toEqual(['#f4c7c3', undefined, undefined, undefined])
    b.wb.setCellInput(s, 3, 1, '5')
    sync()
    expect(fills(a, s)).toEqual(['#f4c7c3', undefined, '#f4c7c3', undefined])
  })

  it('agree on the order of two rules added at the same moment', () => {
    const { a, b, sync, s } = pair()
    a.rules.add(s, SCORES, { kind: 'cell', condition: { op: 'gt', a: '0' }, style: { fill: '#aaaaaa' } })
    b.rules.add(s, SCORES, { kind: 'cell', condition: { op: 'gt', a: '0' }, style: { fill: '#bbbbbb' } })
    sync()
    expect(a.rules.list(s).map((r) => r.id)).toEqual(b.rules.list(s).map((r) => r.id))
    expect(fills(a, s)).toEqual(fills(b, s))
  })

  it('keeps a rule on its cells when the other person inserts rows above it', () => {
    const { a, b, sync, s } = pair()
    a.rules.add(s, SCORES, { kind: 'top', n: 1, style: { fill: '#b7e1cd' } })
    b.wb.insertRows(s, 0, 2)
    sync()
    for (const side of [a, b]) {
      expect(side.rules.list(s)[0]!.range).toEqual({ r1: 3, c1: 1, r2: 6, c2: 1 })
      expect(fills(side, s, 1, [3, 4, 5, 6])).toEqual([undefined, undefined, '#b7e1cd', undefined])
    }
  })
})
