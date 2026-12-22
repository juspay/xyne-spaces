import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { jsonCodec } from '@xyne-sheets/core'
import { Engine } from '@xyne-sheets/engine'
import { Workbook, loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import { orderReplies, timeAgo } from '../src'
import { Comments } from '../src/model'

const ANN = { id: 'u-ann', name: 'Ann' }
const BO = { id: 'u-bo', name: 'Bo' }

function make(doc = new Y.Doc()) {
  const wb = new Workbook(doc, { engine: new Engine() })
  return { wb, comments: wb.use(Comments), doc }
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
const texts = (t: { comments: Comments }, id: string) => t.comments.get(id)!.replies.map((r) => `${r.author.name}: ${r.text}`)

describe('thread helpers', () => {
  it('order replies by time, and by id when two were made at the same moment', () => {
    const r = (id: string, at: number) => ({ id, at, author: ANN, text: id })
    expect(orderReplies([r('b', 5), r('c', 1), r('a', 5)]).map((x) => x.id)).toEqual(['c', 'a', 'b'])
  })
  it('say how long ago in words', () => {
    const now = Date.UTC(2026, 10, 30, 12)
    expect(timeAgo(now - 5_000, now)).toBe('just now')
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 min ago')
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('3 h ago')
    expect(timeAgo(now - 3 * 86_400_000, now)).toMatch(/^2026-11-2\d$/)
    expect(timeAgo(now + 60_000, now)).toBe('just now') // a clock ahead of ours
  })
})

describe('comment threads on a sheet', () => {
  it('hold a conversation in order, and can be resolved and reopened', () => {
    const t = seeded()
    const id = t.comments.add(t.s, 2, 1, ANN, 'Is this total right?', 1000)!
    t.comments.reply(id, BO, 'Checking', 2000)
    t.comments.reply(id, ANN, 'Thanks', 3000)
    expect(texts(t, id)).toEqual(['Ann: Is this total right?', 'Bo: Checking', 'Ann: Thanks'])
    expect(t.comments.at(t.s, 2, 1).map((x) => x.id)).toEqual([id])
    expect(t.comments.at(t.s, 2, 2)).toEqual([])

    t.comments.resolve(id, true)
    expect(t.comments.get(id)!.resolved).toBe(true)
    // A reply reopens it.
    t.comments.reply(id, BO, 'One more thing', 4000)
    expect(t.comments.get(id)!.resolved).toBe(false)
    t.wb.undo()
    expect(t.comments.get(id)!.resolved).toBe(true)
    expect(texts(t, id)).toHaveLength(3)
  })

  it('ignore empty comments, and drop the thread with its last comment', () => {
    const t = seeded()
    expect(t.comments.add(t.s, 0, 0, ANN, '   ')).toBeUndefined()
    const id = t.comments.add(t.s, 0, 0, ANN, 'first', 1)!
    t.comments.reply(id, BO, '  ', 2)
    t.comments.reply(id, BO, 'second', 3)
    const [first, second] = t.comments.get(id)!.replies
    t.comments.edit(id, second!.id, 'second, edited')
    expect(texts(t, id)).toEqual(['Ann: first', 'Bo: second, edited'])
    t.comments.removeReply(id, first!.id)
    expect(texts(t, id)).toEqual(['Bo: second, edited'])
    t.comments.removeReply(id, second!.id)
    expect(t.comments.list(t.s)).toEqual([])
    t.wb.undo()
    expect(texts(t, id)).toEqual(['Bo: second, edited'])
  })

  it('stay on their cell through inserts and go with a deleted row or column', () => {
    const t = seeded()
    const id = t.comments.add(t.s, 2, 1, ANN, 'here', 1)!
    t.wb.insertRows(t.s, 0, 3)
    t.wb.insertCols(t.s, 0, 1)
    expect(t.comments.get(id)).toMatchObject({ row: 5, col: 2 })
    t.wb.deleteCols(t.s, 2, 1)
    expect(t.comments.list(t.s)).toEqual([])
    t.wb.undo()
    expect(t.comments.get(id)).toMatchObject({ row: 5, col: 2 })
    t.wb.deleteRows(t.s, 4, 3)
    expect(t.comments.list(t.s)).toEqual([])
  })

  it('travel in the native file format with authors, times and resolution', () => {
    const t = seeded()
    const id = t.comments.add(t.s, 1, 1, ANN, 'q', 1000)!
    t.comments.reply(id, BO, 'a', 2000)
    t.comments.resolve(id, true)
    t.comments.add(t.s, 3, 0, BO, 'other', 3000)
    const other = make()
    loadSnapshot(other.wb, jsonCodec.read!(jsonCodec.write!(toSnapshot(t.wb)), 'book.json'))
    const list = other.comments.list(other.wb.sheetIds[0]!)
    expect(list.map((x) => [x.row, x.col, x.resolved, x.replies.map((r) => [r.author, r.at, r.text])])).toEqual([
      [1, 1, true, [[ANN, 1000, 'q'], [BO, 2000, 'a']]],
      [3, 0, false, [[BO, 3000, 'other']]],
    ])
  })
})

describe('comment threads between replicas', () => {
  it('keep both replies when two people answer at the same time', () => {
    const { a, b, sync, s } = pair()
    const id = a.comments.add(s, 0, 0, ANN, 'thoughts?', 1000)!
    sync()
    a.comments.reply(id, ANN, 'I think yes', 2000)
    b.comments.reply(id, BO, 'I think no', 2000)
    sync()
    expect(texts(a, id)).toHaveLength(3)
    expect(texts(a, id)).toEqual(texts(b, id))
  })

  it('reopen a thread when a reply arrives after someone resolved it', () => {
    const { a, b, sync, s } = pair()
    const id = a.comments.add(s, 0, 0, ANN, 'done?', 1000)!
    sync()
    a.comments.resolve(id, true)
    sync()
    b.comments.reply(id, BO, 'not yet', 3000)
    sync()
    for (const side of [a, b]) expect(side.comments.get(id)).toMatchObject({ resolved: false })
  })

  it('stay deleted when one person deletes a thread another is replying to', () => {
    const { a, b, sync, s } = pair()
    const id = a.comments.add(s, 0, 0, ANN, 'x', 1000)!
    sync()
    a.comments.remove(id)
    b.comments.reply(id, BO, 'too late', 2000)
    sync()
    for (const side of [a, b]) expect(side.comments.list(s)).toEqual([])
  })

  it('keep two threads when two people comment on the same bare cell at once', () => {
    const { a, b, sync, s } = pair()
    a.comments.add(s, 4, 4, ANN, 'mine', 1000)
    b.comments.add(s, 4, 4, BO, 'mine too', 1001)
    sync()
    expect(a.comments.at(s, 4, 4).map((t) => t.replies[0]!.text)).toEqual(['mine', 'mine too'])
    expect(b.comments.at(s, 4, 4).map((t) => t.id)).toEqual(a.comments.at(s, 4, 4).map((t) => t.id))
  })
})
