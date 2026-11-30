import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Formatting, Hidden, Merges, Names, Sizes, View, loadSnapshot, toSnapshot, type Workbook } from '@xyne-sheets/model'
import { Charts } from '@xyne-sheets/charts/model'
import { Comments } from '@xyne-sheets/comments/model'
import { ConditionalFormats } from '@xyne-sheets/condfmt/model'
import { Filters } from '@xyne-sheets/filter/model'
import { Notes } from '@xyne-sheets/notes/model'
import { Pivots } from '@xyne-sheets/pivot/model'
import { Protection } from '@xyne-sheets/protect/model'
import { createWorkbook } from '@xyne-sheets/sheets'
import { Validations } from '@xyne-sheets/validation/model'

/**
 * Rules every module has to follow, checked for all of them at once.
 *
 * A module that stores anything must be listed here with a way to put some of
 * its data on a sheet. The tests then hold it to the promises the kernel
 * relies on: it stores ids rather than positions, it cleans up after itself,
 * it converges between replicas, and it survives the file format.
 *
 * Adding a module without adding it here fails the first test.
 */
interface Entry {
  /** The module's top-level shared map. */
  map: string
  /** Put some of this module's data on the sheet, near the top-left. */
  populate(wb: Workbook, sheetId: string): void
}

const MODULES: Entry[] = [
  { map: 'xyne-sheets.fmt', populate: (wb, s) => wb.use(Formatting).setStyle(s, { r1: 2, c1: 1, r2: 2, c2: 1 }, { bold: true, fill: '#ffeeaa' }) },
  { map: 'xyne-sheets.sizes', populate: (wb, s) => (wb.use(Sizes).setColWidth(s, 1, 140), wb.use(Sizes).setRowHeight(s, 2, 40)) },
  { map: 'xyne-sheets.hidden', populate: (wb, s) => (wb.use(Hidden).set(s, 'rows', 4, 2, true), wb.use(Hidden).set(s, 'cols', 3, 1, true)) },
  { map: 'xyne-sheets.view', populate: (wb, s) => wb.use(View).setFrozen(s, 1, 1) },
  { map: 'xyne-sheets.merges', populate: (wb, s) => wb.use(Merges).merge(s, { r1: 6, c1: 0, r2: 7, c2: 1 }) },
  { map: 'xyne-sheets.names', populate: (wb, s) => void wb.use(Names).set('Total', 'SUM(B2:B4)', s) },
  { map: 'xyne-sheets.notes', populate: (wb, s) => wb.use(Notes).set(s, 3, 1, 'check') },
  { map: 'xyne-sheets.pivots', populate: (wb, s) => void wb.use(Pivots).add(s, 0, 8, s, { r1: 0, c1: 0, r2: 3, c2: 1 }, { rows: [wb.colId(s, 0)!], values: [{ field: wb.colId(s, 1)!, agg: 'sum' }] }) },
  { map: 'xyne-sheets.filters', populate: (wb, s) => (wb.use(Filters).set(s, { r1: 0, c1: 0, r2: 3, c2: 1 }), wb.use(Filters).setCriterion(s, 0, { hide: ['s:y'] })) },
  {
    map: 'xyne-sheets.condfmt',
    populate: (wb, s) => (void wb.use(ConditionalFormats).add(s, { r1: 1, c1: 1, r2: 3, c2: 1 }, { kind: 'cell', condition: { op: 'gt', a: '1' }, style: { fill: '#b7e1cd' } }), void wb.use(ConditionalFormats).add(s, { r1: 1, c1: 0, r2: 3, c2: 1 }, { kind: 'formula', formula: '$B2>=2', style: { bold: true } })),
  },
  {
    map: 'xyne-sheets.validation',
    populate: (wb, s) => (void wb.use(Validations).add(s, { r1: 1, c1: 0, r2: 3, c2: 0 }, { kind: 'list', items: ['x', 'y'] }), void wb.use(Validations).add(s, { r1: 5, c1: 2, r2: 6, c2: 2 }, { kind: 'range', source: { sheetId: s, range: { r1: 1, c1: 0, r2: 3, c2: 0 } } }, false)),
  },
  {
    map: 'xyne-sheets.comments',
    populate: (wb, s) => {
      const id = wb.use(Comments).add(s, 2, 0, { id: 'u1', name: 'Ann' }, 'is this right?', 1000)!
      wb.use(Comments).reply(id, { id: 'u2', name: 'Bo' }, 'yes', 2000)
    },
  },
  { map: 'xyne-sheets.protect', populate: (wb, s) => void wb.use(Protection).add(s, { r1: 6, c1: 3, r2: 7, c2: 4 }, 'totals', []) },
  { map: 'xyne-sheets.charts', populate: (wb, s) => void wb.use(Charts).add(s, 0, 12, s, { r1: 0, c1: 0, r2: 3, c2: 1 }, { title: 'T' }) },
]
/** Top-level types that belong to the kernel. */
const KERNEL = ['xyne-sheets.sheets', 'xyne-sheets.order', 'xyne-sheets.meta']
/** Module maps that hold nothing per sheet, so removing a sheet leaves them alone. */
const NOT_PER_SHEET = new Set<string>(['xyne-sheets.names']) // names belong to the workbook; one that pointed at a removed sheet reads #REF!

function make(doc = new Y.Doc()) {
  return createWorkbook(doc, { engine: new Engine() })
}

function populated() {
  const wb = make()
  loadSnapshot(wb)
  const s = wb.sheetIds[0]!
  wb.setCells(s, [['k', 'v'], ['x', '1'], ['y', '2'], ['x', '=B2+B3']].flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
  for (const m of MODULES) m.populate(wb, s)
  return { wb, s }
}

const snap = (wb: Workbook) => JSON.parse(JSON.stringify(toSnapshot(wb)))
const size = (wb: Workbook, name: string) => wb.doc.getMap(name).size

describe('every module', () => {
  it('is listed here, and stores its data in one top-level map named xyne-sheets.*', () => {
    const { wb } = populated()
    const names = [...wb.doc.share.keys()].sort()
    expect(names).toEqual([...KERNEL, ...MODULES.map((m) => m.map)].sort())
    for (const m of MODULES) expect(size(wb, m.map), `${m.map} holds nothing after populate`).toBeGreaterThan(0)
  })

  it('stores plain values, never a nested shared type', () => {
    const { wb } = populated()
    for (const m of MODULES) {
      wb.doc.getMap(m.map).forEach((value, key) => {
        expect(value instanceof Y.AbstractType, `${m.map} key ${key} holds a nested Yjs type`).toBe(false)
      })
    }
  })

  it('stores ids, not positions: inserting rows and columns rewrites nothing of its own', () => {
    const { wb, s } = populated()
    const before = MODULES.map((m) => JSON.stringify(wb.doc.getMap(m.map).toJSON()))
    wb.insertRows(s, 0, 3)
    wb.insertCols(s, 0, 2)
    MODULES.forEach((m, i) => expect(JSON.stringify(wb.doc.getMap(m.map).toJSON()), `${m.map} was rewritten by an insert`).toBe(before[i]))
  })

  it('moves with its cells: an insert followed by deleting what was inserted changes nothing', () => {
    const { wb, s } = populated()
    const before = snap(wb)
    wb.insertRows(s, 0, 3)
    wb.insertCols(s, 0, 2)
    expect(snap(wb)).not.toEqual(before)
    wb.deleteRows(s, 0, 3)
    wb.deleteCols(s, 0, 2)
    expect(snap(wb)).toEqual(before)
  })

  it('undoes structural edits completely', () => {
    const { wb, s } = populated()
    const before = snap(wb)
    wb.deleteRows(s, 1, 3)
    wb.deleteCols(s, 0, 1)
    wb.undo()
    wb.undo()
    expect(snap(wb)).toEqual(before)
  })

  it('cleans up when its sheet is removed, and comes back on undo', () => {
    const { wb, s } = populated()
    const second = wb.addSheet('Second')
    const before = snap(wb)
    wb.removeSheet(s)
    for (const m of MODULES) if (!NOT_PER_SHEET.has(m.map)) expect(size(wb, m.map), `${m.map} kept data of a removed sheet`).toBe(0)
    expect(wb.sheetIds).toEqual([second])
    wb.undo()
    expect(snap(wb)).toEqual(before)
  })

  it('is emptied when the workbook is cleared', () => {
    const { wb } = populated()
    wb.clear()
    for (const m of MODULES) expect(size(wb, m.map), `${m.map} survived clear()`).toBe(0)
  })

  it('survives the native file format', () => {
    const { wb } = populated()
    const before = snap(wb)
    const other = make()
    loadSnapshot(other, jsonCodec.read!(jsonCodec.write!(toSnapshot(wb)), 'book.json'))
    expect(snap(other)).toEqual(before)
  })

  it('shows the same thing on a replica that only received updates', () => {
    const { wb } = populated()
    const other = make()
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(wb.doc))
    expect(snap(other)).toEqual(snap(wb))
  })

  it('converges when two people use every feature at once and then structure changes under them', () => {
    const a = make()
    loadSnapshot(a)
    const b = make()
    const sync = () => {
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)))
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)))
    }
    sync()
    const s = a.sheetIds[0]!
    a.setCells(s, [['k', 'v'], ['x', '1'], ['y', '2'], ['x', '4']].flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
    sync()
    // Each side uses half of the features, offline.
    MODULES.forEach((m, i) => m.populate(i % 2 === 0 ? a : b, s))
    a.insertRows(s, 1, 2)
    b.deleteCols(s, 3, 1)
    sync()
    expect(snap(a)).toEqual(snap(b))
    // And the other way round, on top of what is there now.
    MODULES.forEach((m, i) => m.populate(i % 2 === 0 ? b : a, s))
    b.insertCols(s, 0, 1)
    a.deleteRows(s, 5, 1)
    sync()
    expect(snap(a)).toEqual(snap(b))
  })
})
