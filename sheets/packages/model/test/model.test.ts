import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { parseA1, type Scalar } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Clipboard, Formatting, Sizes, Workbook, initBlank, loadSnapshot, toSnapshot } from '../src'

function make(doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  const sheet = () => wb.sheetIds[0]!
  const set = (a1: string, input: string) => {
    const p = parseA1(a1)!
    wb.setCellInput(sheet(), p.row, p.col, input)
  }
  const val = (a1: string): Scalar => {
    const p = parseA1(a1)!
    return wb.getValue(sheet(), p.row, p.col)
  }
  const input = (a1: string) => {
    const p = parseA1(a1)!
    return wb.getInput(sheet(), p.row, p.col)
  }
  return { wb, doc, set, val, input, sheet }
}

/** Two replicas that exchange updates only when told to, to stage concurrent edits. */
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

describe('single replica', () => {
  it('stores, computes and renders', () => {
    const t = make()
    loadSnapshot(t.wb)
    t.set('A1', '10')
    t.set('A2', '32')
    t.set('B1', '=SUM(A1:A2)')
    expect(t.val('B1')).toBe(42)
    expect(t.input('B1')).toBe('=SUM(A1:A2)')
    t.set('A1', '12%')
    expect(t.val('A1')).toBe(0.12)
    expect(t.wb.use(Formatting).getStyle(t.sheet(), 0, 0)).toEqual({ numFmt: '0%' })
  })

  it('keeps references attached when rows and columns move', () => {
    const t = make()
    loadSnapshot(t.wb)
    t.set('A1', '1')
    t.set('A2', '2')
    t.set('A3', '3')
    t.set('C1', '=SUM(A1:A3)+$A$2')
    t.wb.insertRows(t.sheet(), 1, 2) // between A1 and A2
    expect(t.input('C1')).toBe('=SUM(A1:A5)+$A$4')
    expect(t.val('C1')).toBe(8)
    t.wb.insertCols(t.sheet(), 0, 1)
    expect(t.input('D1')).toBe('=SUM(B1:B5)+$B$4')
    expect(t.val('D1')).toBe(8)
  })

  it('shrinks ranges and breaks single references on delete', () => {
    const t = make()
    loadSnapshot(t.wb)
    t.set('A1', '1')
    t.set('A2', '2')
    t.set('A3', '3')
    t.set('C5', '=SUM(A1:A3)')
    t.set('D5', '=A1*2')
    t.wb.deleteRows(t.sheet(), 0, 1)
    expect(t.input('C4')).toBe('=SUM(A1:A2)')
    expect(t.val('C4')).toBe(5)
    expect(t.input('D4')).toBe('=#REF!*2')
    expect(t.val('D4')).toMatchObject({ error: '#REF!' })
    t.wb.undo()
    expect(t.val('C5')).toBe(6)
    expect(t.val('D5')).toBe(2)
  })

  it('renames sheets without touching formulas', () => {
    const t = make()
    loadSnapshot(t.wb)
    const s2 = t.wb.addSheet('Data')
    t.wb.setCellInput(s2, 0, 0, '21')
    t.set('A1', '=Data!A1*2')
    expect(t.val('A1')).toBe(42)
    t.wb.renameSheet(s2, 'My Data')
    expect(t.input('A1')).toBe("='My Data'!A1*2")
    expect(t.val('A1')).toBe(42)
    t.wb.removeSheet(s2)
    expect(t.val('A1')).toMatchObject({ error: '#REF!' })
  })

  it('undoes and redoes', () => {
    const t = make()
    loadSnapshot(t.wb)
    t.set('A1', '1')
    t.wb.stopUndoCapture()
    t.set('A1', '2')
    t.wb.undo()
    expect(t.val('A1')).toBe(1)
    t.wb.redo()
    expect(t.val('A1')).toBe(2)
  })

  it('copies with relative references and tiles a fill', () => {
    const t = make()
    loadSnapshot(t.wb)
    t.set('A1', '1')
    t.set('A2', '2')
    t.set('A3', '3')
    t.set('B1', '=A1*10')
    const clip = t.wb.use(Clipboard).copy(t.sheet(), { r1: 0, c1: 1, r2: 0, c2: 1 })
    t.wb.use(Clipboard).paste(t.sheet(), 1, 1, clip, { r1: 1, c1: 1, r2: 2, c2: 1 })
    expect(t.input('B3')).toBe('=A3*10')
    expect(t.val('B3')).toBe(30)
  })

  it('sorts rows, carrying formulas and blanks correctly', () => {
    const t = make()
    loadSnapshot(t.wb)
    const rows = [['b', '2', '=B1*10'], ['', '', ''], ['a', '3', '=B3*10'], ['C', '1', '=B4*10']]
    t.wb.setCells(t.sheet(), rows.flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
    t.wb.use(Clipboard).sort(t.sheet(), { r1: 0, c1: 0, r2: 3, c2: 2 }, 0)
    expect(['A1', 'A2', 'A3', 'A4'].map(t.val)).toEqual(['a', 'b', 'C', null])
    expect(['C1', 'C2', 'C3'].map(t.val)).toEqual([30, 20, 10])
    expect(t.input('C1')).toBe('=B1*10')
    t.wb.use(Clipboard).sort(t.sheet(), { r1: 0, c1: 0, r2: 3, c2: 2 }, 1, false)
    expect(['B1', 'B2', 'B3', 'B4'].map(t.val)).toEqual([3, 2, 1, null])
    t.wb.undo()
    expect(t.val('A1')).toBe('a')
  })

  it('grows the grid for edits outside it', () => {
    const t = make()
    loadSnapshot(t.wb, { sheets: [{ name: 'S', rowCount: 5, colCount: 3, cells: [] }], styles: [] })
    t.set('E10', 'x')
    expect(t.wb.rowCount(t.sheet())).toBe(10)
    expect(t.wb.colCount(t.sheet())).toBe(5)
    expect(t.val('E10')).toBe('x')
  })

  it('round-trips a snapshot', () => {
    const t = make()
    const snap = {
      sheets: [
        {
          name: 'One',
          rowCount: 20,
          colCount: 5,
          cells: [
            { row: 0, col: 0, value: 5, style: 0 },
            { row: 1, col: 0, value: 10, formula: 'A1*2' },
            { row: 2, col: 1, value: 10, formula: 'Two!A1+rate' },
          ],
          colWidths: { 1: 150 },
          merges: [{ r1: 4, c1: 0, r2: 5, c2: 1 }],
          frozenRows: 1,
        },
        { name: 'Two', rowCount: 10, colCount: 3, cells: [{ row: 0, col: 0, value: 7 }] },
      ],
      styles: [{ bold: true, numFmt: '0.00' }],
      definedNames: [{ name: 'rate', formula: 'One!$A$1-2' }],
    }
    loadSnapshot(t.wb, snap)
    expect(toSnapshot(t.wb)).toEqual(snap)
  })
})

describe('extension points', () => {
  it('a guard can refuse an edit and say why', () => {
    const t = make()
    loadSnapshot(t.wb)
    t.wb.hooks.guard.add((_s, row, _c, next) => (row === 0 && typeof next.value === 'number' && next.value > 100 ? 'At most 100' : undefined))
    expect(t.wb.setCellInput(t.sheet(), 0, 0, '500')).toBe('At most 100')
    expect(t.val('A1')).toBeNull()
    expect(t.wb.setCellInput(t.sheet(), 0, 0, '50')).toBeUndefined()
    expect(t.wb.setCells(t.sheet(), [{ row: 0, col: 1, input: '7' }, { row: 0, col: 2, input: '700' }])).toEqual([{ row: 0, col: 2, reason: 'At most 100' }])
    expect([t.val('A1'), t.val('B1'), t.val('C1')]).toEqual([50, 7, null])
  })

  it('a size override hides rows without touching stored heights', () => {
    const t = make()
    loadSnapshot(t.wb)
    const sizes = t.wb.use(Sizes)
    const hidden = new Set([t.wb.rowId(t.sheet(), 1)!])
    sizes.override((_sheet, axis, id) => (axis === 'rows' && hidden.has(id) ? 0 : undefined))
    expect([...sizes.offsets(t.sheet(), 'rows').slice(0, 4)]).toEqual([0, 24, 24, 48])
    hidden.clear()
    sizes.invalidate()
    expect(sizes.offsets(t.sheet(), 'rows')[2]).toBe(48)
  })

  it('a module is only constructed once and shares the undo stack', () => {
    const t = make()
    loadSnapshot(t.wb)
    expect(t.wb.use(Formatting)).toBe(t.wb.use(Formatting))
    t.wb.use(Formatting).setStyle(t.sheet(), { r1: 0, c1: 0, r2: 0, c2: 0 }, { bold: true })
    t.wb.undo()
    expect(t.wb.use(Formatting).getStyle(t.sheet(), 0, 0)).toBeUndefined()
  })
})

describe('concurrent replicas', () => {
  it('merge two simultaneous first-opens into one sheet', () => {
    const a = make()
    const b = make()
    initBlank(a.wb)
    initBlank(b.wb)
    a.set('A1', 'a')
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc))
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
    for (const r of [a, b]) {
      expect(r.wb.sheetIds).toEqual(['sheet1'])
      expect(r.wb.rowCount('sheet1')).toBe(1000)
    }
    b.set('B2', '=1+1')
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
    expect(a.val('B2')).toBe(2)
    expect(toSnapshot(a.wb)).toEqual(toSnapshot(b.wb))
  })

  it('converge on plain edits', () => {
    const { a, b, sync } = pair()
    a.set('A1', '1')
    b.set('B1', '=A1+1')
    sync()
    expect(a.val('B1')).toBe(2)
    expect(b.val('B1')).toBe(2)
  })

  it('keep a formula pointing at the same cells when a row is inserted concurrently', () => {
    const { a, b, sync } = pair()
    a.set('A1', '1')
    a.set('A2', '2')
    sync()
    a.wb.insertRows(a.sheet(), 0, 1) // A1,A2 become A2,A3 on replica a
    b.set('C1', '=A1+A2') // written against the old positions
    sync()
    for (const r of [a, b]) {
      expect(r.input('C2')).toBe('=A2+A3')
      expect(r.val('C2')).toBe(3)
    }
  })

  it('keep an edit in the row it was made in when rows are deleted above', () => {
    const { a, b, sync } = pair()
    a.wb.deleteRows(a.sheet(), 0, 2)
    b.set('A5', 'hello')
    sync()
    expect(a.val('A3')).toBe('hello')
    expect(b.val('A3')).toBe('hello')
  })

  it('merge formatting per attribute and keep it apart from content', () => {
    const { a, b, sync } = pair()
    const cell = { r1: 0, c1: 0, r2: 0, c2: 0 }
    a.wb.use(Formatting).setStyle(a.sheet(), cell, { bold: true })
    b.wb.use(Formatting).setStyle(b.sheet(), cell, { fill: '#ffff00' })
    b.set('A1', 'text')
    sync()
    for (const r of [a, b]) {
      expect(r.wb.use(Formatting).getStyle(r.sheet(), 0, 0)).toEqual({ bold: true, fill: '#ffff00' })
      expect(r.val('A1')).toBe('text')
    }
  })

  it('resolve same-cell conflicts to one winner everywhere', () => {
    const { a, b, sync } = pair()
    a.set('A1', 'from a')
    b.set('A1', 'from b')
    sync()
    expect(a.val('A1')).toBe(b.val('A1'))
  })

  it('undo only the local user\'s edits', () => {
    const { a, b, sync } = pair()
    a.set('A1', 'mine')
    b.set('B1', 'theirs')
    sync()
    a.wb.undo()
    sync()
    expect(b.val('A1')).toBeNull()
    expect(b.val('B1')).toBe('theirs')
  })

  it('converge under random concurrent edits', () => {
    const { a, b, sync } = pair()
    let seed = 42
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
    for (let round = 0; round < 30; round++) {
      for (const r of [a, b]) {
        for (let i = 0; i < 5; i++) {
          const s = r.sheet()
          const row = rnd(12)
          const col = rnd(6)
          switch (rnd(7)) {
            case 0:
              r.wb.insertRows(s, row, 1)
              break
            case 1:
              r.wb.deleteRows(s, row, 1)
              break
            case 2:
              r.wb.insertCols(s, col, 1)
              break
            case 3:
              r.wb.setCellInput(s, row, col, `=SUM(A1:B${rnd(10) + 1})+${String.fromCharCode(65 + rnd(5))}${rnd(10) + 1}`)
              break
            case 4:
              r.wb.use(Formatting).setStyle(s, { r1: row, c1: col, r2: row, c2: col }, { bold: rnd(2) === 0 })
              break
            default:
              r.wb.setCellInput(s, row, col, String(rnd(100)))
          }
        }
      }
      sync()
      expect(toSnapshot(a.wb)).toEqual(toSnapshot(b.wb))
    }
  })
})
