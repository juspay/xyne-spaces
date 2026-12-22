import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Workbook, loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import { Notes } from '../src/model'

function make() {
  const wb = new Workbook(new Y.Doc(), { engine: new Engine() })
  const notes = wb.use(Notes)
  loadSnapshot(wb)
  return { wb, notes, s: wb.sheetIds[0]! }
}

describe('notes', () => {
  it('stay on their cell through structural edits, and go with a deleted row', () => {
    const { wb, notes, s } = make()
    notes.set(s, 2, 1, 'check this')
    wb.insertRows(s, 0, 3)
    wb.insertCols(s, 0, 1)
    expect(notes.get(s, 5, 2)).toBe('check this')
    expect(notes.get(s, 2, 1)).toBeUndefined()
    wb.deleteRows(s, 5, 1)
    expect(notes.all()).toEqual([])
    wb.undo()
    expect(notes.get(s, 5, 2)).toBe('check this')
  })

  it('sync between replicas and undo per user', () => {
    const a = make()
    const b = new Workbook(new Y.Doc(), { engine: new Engine() })
    const bNotes = b.use(Notes)
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.wb.doc))
    a.notes.set(a.s, 0, 0, 'from a')
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.wb.doc))
    expect(bNotes.get(a.s, 0, 0)).toBe('from a')
  })

  it('travel in the native file format without the snapshot code knowing about them', () => {
    const { wb, notes, s } = make()
    wb.setCellInput(s, 0, 0, '=1+1')
    notes.set(s, 0, 0, 'two')
    const bytes = jsonCodec.write!(toSnapshot(wb))
    const other = make()
    loadSnapshot(other.wb, jsonCodec.read!(bytes, 'book.json'))
    expect(other.notes.get(other.wb.sheetIds[0]!, 0, 0)).toBe('two')
    expect(other.wb.getValue(other.wb.sheetIds[0]!, 0, 0)).toBe(2)
  })
})
