import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { parseA1, type Scalar } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Clipboard, Formatting, Workbook, findCells, loadSnapshot, replaceCells } from '../src'

function make(rows: string[][]) {
  const wb = new Workbook(new Y.Doc(), { engine: new Engine() })
  loadSnapshot(wb)
  const s = wb.sheetIds[0]!
  wb.setCells(s, rows.flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
  const val = (a1: string): Scalar => wb.getValue(s, parseA1(a1)!.row, parseA1(a1)!.col)
  const input = (a1: string) => wb.getInput(s, parseA1(a1)!.row, parseA1(a1)!.col)
  const column = (col: number, n: number) => Array.from({ length: n }, (_, r) => wb.getValue(s, r, col))
  return { wb, s, val, input, column, clip: wb.use(Clipboard), fmt: wb.use(Formatting) }
}

const at = (ms: { row: number; col: number }[]) => ms.map((m) => `${String.fromCharCode(65 + m.col)}${m.row + 1}`)

describe('find', () => {
  const data = [
    ['Apple', 'apple pie', '=A1&"s"'],
    ['Pear', '12', '=B2*10'],
    ['', 'APPLE', '120'],
  ]

  it('matches what cells display, in reading order, ignoring case unless told', () => {
    const t = make(data)
    expect(at(findCells(t.wb, t.s, 'apple'))).toEqual(['A1', 'B1', 'C1', 'B3'])
    expect(at(findCells(t.wb, t.s, 'apple', { matchCase: true }))).toEqual(['B1'])
    expect(at(findCells(t.wb, t.s, 'apple', { wholeCell: true }))).toEqual(['A1', 'B3'])
    expect(at(findCells(t.wb, t.s, '12'))).toEqual(['B2', 'C2', 'C3'])
    expect(findCells(t.wb, t.s, '')).toEqual([])
    expect(findCells(t.wb, t.s, 'nothing here')).toEqual([])
  })

  it('sees the number as formatted, and formula text only when asked', () => {
    const t = make(data)
    t.fmt.setStyle(t.s, { r1: 2, c1: 2, r2: 2, c2: 2 }, { numFmt: '$#,##0.00' })
    expect(at(findCells(t.wb, t.s, '$120.00'))).toEqual(['C3'])
    expect(at(findCells(t.wb, t.s, 'A1&'))).toEqual([])
    expect(at(findCells(t.wb, t.s, 'A1&', { formulas: true }))).toEqual(['C1'])
    expect(at(findCells(t.wb, t.s, '*10', { formulas: true }))).toEqual(['C2'])
  })
})

describe('replace', () => {
  it('rewrites what was typed, leaves formulas alone unless asked, and is one undo step', () => {
    const t = make([
      ['Apple', 'apple pie', '=A1&" apple"'],
      ['Pear', 'APPLE'],
    ])
    const matches = findCells(t.wb, t.s, 'apple')
    expect(replaceCells(t.wb, matches, 'apple', 'Plum')).toEqual({ changed: 3, refused: [] })
    expect([t.input('A1'), t.input('B1'), t.input('B2')]).toEqual(['Plum', 'Plum pie', 'Plum'])
    expect(t.input('C1')).toBe('=A1&" apple"') // the formula itself was not edited
    expect(t.val('C1')).toBe('Plum apple') // but it follows A1
    t.wb.undo()
    expect([t.input('A1'), t.input('B1'), t.input('B2')]).toEqual(['Apple', 'apple pie', 'APPLE'])

    const inFormulas = findCells(t.wb, t.s, 'apple', { formulas: true })
    replaceCells(t.wb, inFormulas, 'apple', 'fig', { formulas: true })
    expect(t.input('C1')).toBe('=A1&" fig"')
    expect(t.val('C1')).toBe('fig fig')
  })

  it('replaces every occurrence in a cell, treats the query literally, and converts a result that is a number', () => {
    const t = make([['a.b.a.b', '7 kg', 'x']])
    replaceCells(t.wb, findCells(t.wb, t.s, '.'), '.', '-')
    expect(t.input('A1')).toBe('a-b-a-b')
    expect(t.input('C1')).toBe('x') // "." is not a wildcard
    replaceCells(t.wb, findCells(t.wb, t.s, ' kg'), ' kg', '')
    expect(t.val('B1')).toBe(7) // what is left is a number, so it is stored as one
  })
})

describe('borders', () => {
  const edges = (t: ReturnType<typeof make>, a1: string) => {
    const p = parseA1(a1)!
    const st = t.fmt.getStyle(t.s, p.row, p.col) ?? {}
    return ['Top', 'Right', 'Bottom', 'Left'].filter((e) => (st as Record<string, unknown>)[`border${e}`]).join(' ')
  }
  const BOX = { r1: 0, c1: 0, r2: 2, c2: 2 }

  it('draws the rim, the inside, one side, or everything', () => {
    const t = make([['x']])
    t.fmt.setBorders(t.s, BOX, 'outer')
    expect([edges(t, 'A1'), edges(t, 'B1'), edges(t, 'B2'), edges(t, 'C3')]).toEqual(['Top Left', 'Top', '', 'Right Bottom'])
    t.fmt.setBorders(t.s, BOX, 'none')
    expect(edges(t, 'A1')).toBe('')
    t.fmt.setBorders(t.s, BOX, 'bottom', { style: 'thick', color: '#ff0000' })
    expect([edges(t, 'A1'), edges(t, 'A3')]).toEqual(['', 'Bottom'])
    expect(t.fmt.getStyle(t.s, 2, 1)!.borderBottom).toEqual({ style: 'thick', color: '#ff0000' })
    t.fmt.setBorders(t.s, BOX, 'all')
    expect(edges(t, 'B2')).toBe('Top Right Bottom Left')
    t.wb.undo()
    expect(edges(t, 'B2')).toBe('')
    expect(edges(t, 'A3')).toBe('Bottom')
  })

  it('keeps other formatting, and "none" removes only borders', () => {
    const t = make([['x']])
    t.fmt.setStyle(t.s, BOX, { bold: true })
    t.fmt.setBorders(t.s, BOX, 'all')
    t.fmt.setBorders(t.s, BOX, 'none')
    expect(t.fmt.getStyle(t.s, 1, 1)).toEqual({ bold: true })
  })
})

describe('data cleanup', () => {
  it('removes rows that repeat an earlier one, closing the gap and moving formulas with their row', () => {
    const t = make([
      ['a', '1', '=B1*2'],
      ['b', '2', '=B2*2'],
      ['A', '1', '=B3*2'],
      ['c', '3', '=B4*2'],
      [' b ', '2', '=B5*2'],
    ])
    expect(t.clip.removeDuplicates(t.s, { r1: 0, c1: 0, r2: 4, c2: 2 })).toBe(2)
    expect(t.column(0, 5)).toEqual(['a', 'b', 'c', null, null])
    expect(t.column(2, 5)).toEqual([2, 4, 6, null, null])
    expect(t.input('C3')).toBe('=B3*2')
    t.wb.undo()
    expect(t.column(0, 5)).toEqual(['a', 'b', 'A', 'c', ' b '])
    expect(t.clip.removeDuplicates(t.s, { r1: 0, c1: 0, r2: 1, c2: 2 })).toBe(0)
  })

  it('trims text cells only, leaving numbers and formulas alone', () => {
    const t = make([['  hello   world ', '=" x "', ' 5 ', 'fine']])
    expect(t.clip.trimWhitespace(t.s, { r1: 0, c1: 0, r2: 0, c2: 3 })).toBe(1)
    expect(t.input('A1')).toBe('hello world')
    expect(t.val('B1')).toBe(' x ')
    expect(t.val('C1')).toBe(5)
  })

  it('does not copy formatting that a rule laid over a cell', () => {
    const t = make([['1'], ['2']])
    t.fmt.decorate((_s, row) => (row === 0 ? { fill: '#ff0000' } : undefined), { over: true })
    expect(t.fmt.getStyle(t.s, 0, 0)).toEqual({ fill: '#ff0000' })
    t.clip.sort(t.s, { r1: 0, c1: 0, r2: 1, c2: 0 }, 0, false)
    // The rule still colours row 1; nothing was written into the cells' own formatting.
    expect(t.fmt.baseStyle(t.s, 0, 0)).toBeUndefined()
    expect(t.fmt.baseStyle(t.s, 1, 0)).toBeUndefined()
  })
})
