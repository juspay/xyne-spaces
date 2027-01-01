import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Formatting, Workbook, loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import { allowed, parseItems } from '../src'
import { Validations } from '../src/model'

function make(doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  return { wb, rules: wb.use(Validations), doc }
}

function seeded() {
  const t = make()
  loadSnapshot(t.wb)
  return { ...t, s: t.wb.sheetIds[0]! }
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

const COL_A = { r1: 0, c1: 0, r2: 9, c2: 0 }

describe('rule checks', () => {
  it('allow blanks, match list items without regard to case, and compare numbers as shown', () => {
    const list = { kind: 'list' as const, items: ['Open', 'Done', '10'] }
    expect(allowed(list, null, '', list.items)).toBe(true)
    expect(allowed(list, 'done', 'done', list.items)).toBe(true)
    expect(allowed(list, 10, '10', list.items)).toBe(true)
    expect(allowed(list, 'Later', 'Later', list.items)).toBe(false)
    expect(allowed({ kind: 'checkbox' }, true, 'TRUE')).toBe(true)
    expect(allowed({ kind: 'checkbox' }, 'yes', 'yes')).toBe(false)
    expect(allowed({ kind: 'condition', condition: { op: 'between', a: '1', b: '5' } }, 3, '3')).toBe(true)
    expect(allowed({ kind: 'condition', condition: { op: 'between', a: '1', b: '5' } }, 'three', 'three')).toBe(false)
  })

  it('reads typed items: trimmed, without blanks or repeats', () => {
    expect(parseItems(' Open, done ,,Open\nLater ')).toEqual(['Open', 'done', 'Later'])
  })
})

describe('validation on a sheet', () => {
  it('refuses an entry that breaks a strict rule and says why, and lets a good one through', () => {
    const t = seeded()
    t.rules.add(t.s, COL_A, { kind: 'list', items: ['Open', 'Done'] })
    expect(t.wb.setCellInput(t.s, 0, 0, 'Later')).toBe('Choose one of: Open, Done.')
    expect(t.wb.getValue(t.s, 0, 0)).toBeNull()
    expect(t.wb.setCellInput(t.s, 0, 0, 'done')).toBeUndefined()
    expect(t.wb.getValue(t.s, 0, 0)).toBe('done')
    // Outside the range nothing is checked.
    expect(t.wb.setCellInput(t.s, 0, 1, 'Later')).toBeUndefined()
    // Clearing is always allowed.
    t.wb.clearRange(t.s, COL_A)
    expect(t.wb.getValue(t.s, 0, 0)).toBeNull()
  })

  it('refuses only the bad cells of a paste', () => {
    const t = seeded()
    t.rules.add(t.s, COL_A, { kind: 'condition', condition: { op: 'gt', a: '0' } })
    const refused = t.wb.setCells(t.s, [
      { row: 0, col: 0, input: '5' },
      { row: 1, col: 0, input: '-1' },
      { row: 2, col: 0, input: 'abc' },
      { row: 3, col: 0, input: '7' },
    ])
    expect(refused.map((r) => r.row)).toEqual([1, 2])
    expect([0, 1, 2, 3].map((r) => t.wb.getValue(t.s, r, 0))).toEqual([5, null, null, 7])
  })

  it('accepts and marks under a lenient rule, and marks a formula whose value breaks a strict one', () => {
    const t = seeded()
    t.rules.add(t.s, COL_A, { kind: 'condition', condition: { op: 'lte', a: '10' } }, false)
    expect(t.wb.setCellInput(t.s, 0, 0, '50')).toBeUndefined()
    expect(t.rules.isInvalid(t.s, 0, 0)).toBe(true)
    t.wb.setCellInput(t.s, 0, 0, '5')
    expect(t.rules.isInvalid(t.s, 0, 0)).toBe(false)

    const strict = t.rules.add(t.s, { r1: 0, c1: 2, r2: 5, c2: 2 }, { kind: 'condition', condition: { op: 'lte', a: '10' } })!
    expect(t.wb.setCellInput(t.s, 0, 2, '=B1*2')).toBeUndefined() // its value is not known when it is typed
    expect(t.rules.isInvalid(t.s, 0, 2)).toBe(false)
    t.wb.setCellInput(t.s, 0, 1, '30')
    expect(t.rules.isInvalid(t.s, 0, 2)).toBe(true)
    t.rules.remove(strict)
    expect(t.rules.isInvalid(t.s, 0, 2)).toBe(false)
  })

  it('reads a dropdown from a range and follows it as the range changes', () => {
    const t = seeded()
    t.wb.setCells(t.s, ['Red', 'Green', 'Red', ''].map((input, row) => ({ row, col: 5, input })))
    const id = t.rules.add(t.s, COL_A, { kind: 'range', source: { sheetId: t.s, range: { r1: 0, c1: 5, r2: 3, c2: 5 } } })!
    expect(t.rules.items(id)).toEqual(['Red', 'Green'])
    expect(t.wb.setCellInput(t.s, 0, 0, 'Blue')).toMatch(/Choose one of: Red, Green/)
    t.wb.setCellInput(t.s, 3, 5, 'Blue')
    expect(t.rules.items(id)).toEqual(['Red', 'Green', 'Blue'])
    expect(t.wb.setCellInput(t.s, 0, 0, 'Blue')).toBeUndefined()
    // Removing an item from the source leaves the cell that used it marked.
    t.wb.setCellInput(t.s, 3, 5, '')
    expect(t.rules.isInvalid(t.s, 0, 0)).toBe(true)
  })

  it('makes tick boxes take TRUE or FALSE and hides the word behind the box', () => {
    const t = seeded()
    t.rules.add(t.s, { r1: 0, c1: 1, r2: 3, c2: 1 }, { kind: 'checkbox' })
    expect(t.wb.setCellInput(t.s, 0, 1, 'yes')).toMatch(/tick box/)
    expect(t.wb.setCellInput(t.s, 0, 1, 'TRUE')).toBeUndefined()
    expect(t.wb.getValue(t.s, 0, 1)).toBe(true)
    const fmt = t.wb.use(Formatting)
    expect(fmt.getStyle(t.s, 0, 1)).toEqual({ color: 'rgba(0,0,0,0)' })
    expect(fmt.baseStyle(t.s, 0, 1)).toBeUndefined()
    expect(fmt.getStyle(t.s, 1, 1)).toBeUndefined() // empty: nothing to hide
    t.wb.setCellInput(t.s, 5, 0, '=COUNTIF(B1:B4,TRUE)')
    expect(t.wb.getValue(t.s, 5, 0)).toBe(1)
  })

  it('lets a later rule take over where two overlap', () => {
    const t = seeded()
    t.rules.add(t.s, COL_A, { kind: 'list', items: ['a'] })
    const later = t.rules.add(t.s, { r1: 0, c1: 0, r2: 1, c2: 0 }, { kind: 'checkbox' })!
    expect(t.rules.at(t.s, 0, 0)!.id).toBe(later)
    expect(t.rules.at(t.s, 5, 0)!.rule.kind).toBe('list')
    expect(t.rules.at(t.s, 5, 5)).toBeUndefined()
  })

  it('keeps its range and its source on the same cells through inserts, and shrinks with deletes', () => {
    const t = seeded()
    t.wb.setCells(t.s, ['Red', 'Green'].map((input, row) => ({ row, col: 5, input })))
    const id = t.rules.add(t.s, { r1: 2, c1: 0, r2: 4, c2: 0 }, { kind: 'range', source: { sheetId: t.s, range: { r1: 0, c1: 5, r2: 1, c2: 5 } } })!
    t.wb.insertRows(t.s, 0, 2)
    t.wb.insertCols(t.s, 0, 1)
    const v = t.rules.list(t.s)[0]!
    expect(v.range).toEqual({ r1: 4, c1: 1, r2: 6, c2: 1 })
    expect(v.rule).toEqual({ kind: 'range', source: { sheetId: t.s, range: { r1: 2, c1: 6, r2: 3, c2: 6 } } })
    expect(t.rules.items(id)).toEqual(['Red', 'Green'])
    t.wb.deleteRows(t.s, 3, 1) // the last row of the source
    expect(t.rules.items(id)).toEqual(['Red'])
    t.wb.deleteRows(t.s, 3, 3)
    expect(t.rules.list(t.s)).toEqual([])
    t.wb.undo()
    expect(t.rules.list(t.s)[0]!.id).toBe(id)
  })

  it('travels in the native file format', () => {
    const t = seeded()
    const second = t.wb.addSheet('Lists')
    t.wb.setCells(second, ['Red', 'Green'].map((input, row) => ({ row, col: 0, input })))
    t.rules.add(t.s, COL_A, { kind: 'range', source: { sheetId: second, range: { r1: 0, c1: 0, r2: 1, c2: 0 } } }, false)
    t.rules.add(t.s, { r1: 0, c1: 1, r2: 2, c2: 1 }, { kind: 'checkbox' })
    const other = make()
    loadSnapshot(other.wb, jsonCodec.read!(jsonCodec.write!(toSnapshot(t.wb)), 'book.json'))
    const [s1, s2] = other.wb.sheetIds
    expect(other.rules.list(s1!).map((v) => [v.range, v.rule, v.strict])).toEqual([
      [COL_A, { kind: 'range', source: { sheetId: s2, range: { r1: 0, c1: 0, r2: 1, c2: 0 } } }, false],
      [{ r1: 0, c1: 1, r2: 2, c2: 1 }, { kind: 'checkbox' }, true],
    ])
    expect(other.wb.setCellInput(s1!, 0, 1, 'no')).toMatch(/tick box/)
  })
})

describe('validation between replicas', () => {
  it('applies a rule made by one person to entries by the other', () => {
    const { a, b, sync, s } = pair()
    a.rules.add(s, COL_A, { kind: 'list', items: ['Open', 'Done'] })
    sync()
    expect(b.wb.setCellInput(s, 0, 0, 'Later')).toMatch(/Choose one of/)
    expect(b.wb.setCellInput(s, 0, 0, 'Open')).toBeUndefined()
    sync()
    expect(a.wb.getValue(s, 0, 0)).toBe('Open')
  })

  it('cannot refuse an entry made before the rule arrived, so it marks it on both sides', () => {
    const { a, b, sync, s } = pair()
    a.rules.add(s, COL_A, { kind: 'list', items: ['Open', 'Done'] })
    // b has not heard of the rule yet.
    expect(b.wb.setCellInput(s, 2, 0, 'Later')).toBeUndefined()
    sync()
    for (const side of [a, b]) {
      expect(side.wb.getValue(s, 2, 0)).toBe('Later')
      expect(side.rules.isInvalid(s, 2, 0)).toBe(true)
      expect(side.rules.isInvalid(s, 3, 0)).toBe(false)
    }
  })

  it('keeps a rule on its cells when the other person inserts rows above it', () => {
    const { a, b, sync, s } = pair()
    a.rules.add(s, { r1: 0, c1: 0, r2: 1, c2: 0 }, { kind: 'checkbox' })
    b.wb.insertRows(s, 0, 3)
    sync()
    for (const side of [a, b]) {
      expect(side.rules.list(s)[0]!.range).toEqual({ r1: 3, c1: 0, r2: 4, c2: 0 })
      expect(side.rules.at(s, 0, 0)).toBeUndefined()
      expect(side.rules.at(s, 3, 0)!.rule.kind).toBe('checkbox')
    }
  })
})
