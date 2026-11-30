import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Workbook, findCells, loadSnapshot, replaceCells, toSnapshot } from '@xyne-sheets/model'
import { mayEdit } from '../src'
import { Protection } from '../src/model'

function make(user: string | undefined, doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  const protection = wb.use(Protection)
  protection.setUser(user)
  return { wb, protection, doc }
}
function seeded(user: string | undefined = 'ann') {
  const t = make(user)
  loadSnapshot(t.wb)
  const s = t.wb.sheetIds[0]!
  t.wb.setCells(s, [['Item', 'Qty'], ['a', '1'], ['b', '2']].flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
  return { ...t, s }
}
const QTY = { r1: 1, c1: 1, r2: 2, c2: 1 }

describe('who may edit', () => {
  it('lets anyone edit when nobody is singled out, and only the listed people otherwise', () => {
    expect(mayEdit([], 'ann')).toBe(true)
    expect(mayEdit([], undefined)).toBe(true)
    expect(mayEdit(['ann'], 'ann')).toBe(true)
    expect(mayEdit(['ann'], 'bo')).toBe(false)
    expect(mayEdit(['ann'], undefined)).toBe(false)
  })
})

describe('protected ranges on a sheet', () => {
  it('refuse typing, pasting and clearing by someone who is not an editor, and say why', () => {
    const t = seeded('bo')
    t.protection.add(t.s, QTY, 'audited figures', ['ann'])
    expect(t.wb.setCellInput(t.s, 1, 1, '99')).toBe('This cell is protected (audited figures) and you are not one of its editors.')
    expect(t.wb.getValue(t.s, 1, 1)).toBe(1)
    // A paste over a mix of cells: only the protected ones are refused.
    const refused = t.wb.setCells(t.s, [{ row: 1, col: 0, input: 'x' }, { row: 1, col: 1, input: '5' }, { row: 2, col: 1, input: '6' }])
    expect(refused.map((r) => [r.row, r.col])).toEqual([[1, 1], [2, 1]])
    expect(t.wb.getValue(t.s, 1, 0)).toBe('x')
    // Clearing goes through the same guard.
    expect(t.wb.clearRange(t.s, { r1: 0, c1: 0, r2: 5, c2: 5 }).map((r) => [r.row, r.col])).toEqual([[1, 1], [2, 1]])
    expect([t.wb.getValue(t.s, 0, 0), t.wb.getValue(t.s, 1, 1), t.wb.getValue(t.s, 2, 1)]).toEqual([null, 1, 2])
    // And so does find and replace.
    expect(replaceCells(t.wb, findCells(t.wb, t.s, '2'), '2', '7').refused).toHaveLength(1)
    expect(t.wb.getValue(t.s, 2, 1)).toBe(2)
  })

  it('let an editor work as usual, and stop guarding once removed', () => {
    const t = seeded('ann')
    const id = t.protection.add(t.s, QTY, '', ['ann'])
    expect(t.wb.setCellInput(t.s, 1, 1, '99')).toBeUndefined()
    expect(t.protection.canEdit(t.s, 1, 1)).toBe(true)
    t.protection.setUser('bo')
    expect(t.protection.canEdit(t.s, 1, 1)).toBe(false)
    expect(t.protection.blocking(t.s, 1, 1)!.id).toBe(id)
    expect(t.wb.setCellInput(t.s, 2, 1, '5')).toBe('This cell is protected and you are not one of its editors.')
    t.protection.remove(id)
    expect(t.wb.setCellInput(t.s, 2, 1, '5')).toBeUndefined()
    t.wb.undo()
    t.wb.undo()
    expect(t.protection.list(t.s)).toHaveLength(1)
  })

  it('apply every range that covers a cell: being an editor of one is not enough', () => {
    const t = seeded('ann')
    t.protection.add(t.s, QTY, 'mine', ['ann'])
    t.protection.add(t.s, { r1: 2, c1: 0, r2: 2, c2: 5 }, 'row for Bo', ['bo'])
    expect(t.protection.canEdit(t.s, 1, 1)).toBe(true)
    expect(t.protection.canEdit(t.s, 2, 1)).toBe(false)
    expect(t.protection.at(t.s, 2, 1).map((p) => p.description).sort()).toEqual(['mine', 'row for Bo'])
  })

  it('cover a very large range without indexing every cell', () => {
    const t = seeded('bo')
    t.wb.ensureSize(t.s, 5000, 26)
    // 5000 rows by 23 columns: far past the point where cells are indexed one by one.
    t.protection.add(t.s, { r1: 0, c1: 3, r2: 4999, c2: 25 }, 'big', ['ann'])
    expect(t.protection.canEdit(t.s, 4500, 10)).toBe(false)
    expect(t.protection.canEdit(t.s, 4500, 2)).toBe(true)
    expect(t.wb.setCellInput(t.s, 4999, 25, 'x')).toMatch(/protected \(big\)/)
  })

  it('keep their range on the same cells through inserts and shrink with deletes', () => {
    const t = seeded('bo')
    const id = t.protection.add(t.s, QTY, '', ['ann'])
    t.wb.insertRows(t.s, 0, 2)
    t.wb.insertCols(t.s, 0, 1)
    expect(t.protection.list(t.s)[0]!.range).toEqual({ r1: 3, c1: 2, r2: 4, c2: 2 })
    expect(t.protection.canEdit(t.s, 1, 1)).toBe(true)
    expect(t.protection.canEdit(t.s, 3, 2)).toBe(false)
    t.wb.deleteRows(t.s, 4, 1)
    expect(t.protection.list(t.s)[0]!.range).toEqual({ r1: 3, c1: 2, r2: 3, c2: 2 })
    t.wb.deleteRows(t.s, 3, 1)
    expect(t.protection.list(t.s)).toEqual([])
    t.wb.undo()
    expect(t.protection.list(t.s)[0]!.id).toBe(id)
  })

  it('travel in the native file format', () => {
    const t = seeded('ann')
    t.protection.add(t.s, QTY, 'audited', ['ann', 'cy'])
    const other = make('bo')
    loadSnapshot(other.wb, jsonCodec.read!(jsonCodec.write!(toSnapshot(t.wb)), 'book.json'))
    const s = other.wb.sheetIds[0]!
    expect(other.protection.list(s).map((p) => [p.range, p.description, p.editors])).toEqual([[QTY, 'audited', ['ann', 'cy']]])
    expect(other.wb.setCellInput(s, 1, 1, '0')).toMatch(/protected/)
  })
})

describe('protected ranges between replicas', () => {
  it('guard on the replica of whoever is not an editor, as soon as the range arrives', () => {
    const a = seeded('ann')
    const b = make('bo')
    const sync = () => {
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)))
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)))
    }
    sync()
    a.protection.add(a.s, QTY, 'audited', ['ann'])
    // Bo has not heard of it yet: the edit goes in, and nothing can take it back.
    expect(b.wb.setCellInput(a.s, 1, 1, '50')).toBeUndefined()
    sync()
    expect(a.wb.getValue(a.s, 1, 1)).toBe(50)
    // From now on Bo's replica refuses, Ann's does not.
    expect(b.wb.setCellInput(a.s, 1, 1, '60')).toMatch(/protected \(audited\)/)
    expect(a.wb.setCellInput(a.s, 1, 1, '70')).toBeUndefined()
    sync()
    expect(b.wb.getValue(a.s, 1, 1)).toBe(70)
  })
})
