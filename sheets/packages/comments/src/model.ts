import { SnapshotParts, sheetKey, splitSheetKey, type Workbook } from '@xyne-sheets/model'
import { orderReplies, type Author, type Reply } from './index'

/**
 * Comment threads on cells: a first comment and the replies to it.
 *
 * Storage: `xyne-sheets.comments`, one entry per piece of a thread, so two people
 * replying at once both keep their reply:
 *
 *   sheetId/threadId|at          ids of the row and column of the cell
 *   sheetId/threadId|r/replyId   one comment: who, when, what
 *   sheetId/threadId|done        present once the thread is resolved
 *
 * A thread exists while it has `at` and at least one reply. It is keyed to
 * its cell's ids, so it stays on that cell when rows are inserted.
 */
type StoredAt = [rowId: string, colId: string]
interface StoredReply {
  u: string
  n: string
  t: number
  x: string
}

export interface Thread {
  /** `sheetId/threadId`. */
  id: string
  sheetId: string
  row: number
  col: number
  resolved: boolean
  /** Oldest first; the first is the comment that opened the thread. */
  replies: Reply[]
}

interface SavedThread {
  sheet: number
  row: number
  col: number
  resolved: boolean
  replies: { author: Author; at: number; text: string }[]
}

/** The thread a key belongs to: everything before the first "|" (ids never contain one). */
const threadOf = (key: string) => key.slice(0, key.indexOf('|'))

export class Comments {
  private readonly map
  /** sheetId -> threads, rebuilt when the map changes. */
  private cache: Map<string, Thread[]> | null = null

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<unknown>('xyne-sheets.comments', {
      onChange: () => {
        this.cache = null
        return 'format'
      },
    })
    wb.hooks.load.add(() => (this.cache = null))
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      const part = axis === 'rows' ? 0 : 1
      for (const [k, v] of [...this.map.entries()]) {
        if (!k.endsWith('|at') || splitSheetKey(k)[0] !== sheetId || !doomed.has((v as StoredAt)[part])) continue
        this.drop(k.slice(0, -3))
      }
    })
    wb.hooks.removeSheet.add((sheetId) => {
      for (const k of [...this.map.keys()]) if (splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(SnapshotParts).add({
      key: 'comments',
      save: () => {
        const sheets = wb.sheetIds
        const saved: SavedThread[] = sheets.flatMap((id, sheet) =>
          this.list(id).map((t) => ({ sheet, row: t.row, col: t.col, resolved: t.resolved, replies: t.replies.map((r) => ({ author: r.author, at: r.at, text: r.text })) })),
        )
        return saved.length ? saved : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const t of data as SavedThread[]) {
          const sheetId = sheetIds[t.sheet]
          const first = t.replies[0]
          if (sheetId === undefined || !first) continue
          const id = this.add(sheetId, t.row, t.col, first.author, first.text, first.at)
          if (id === undefined) continue
          for (const r of t.replies.slice(1)) this.reply(id, r.author, r.text, r.at)
          if (t.resolved) this.resolve(id, true)
        }
      },
    })
  }

  private drop(thread: string): void {
    for (const k of [...this.map.keys()]) if (threadOf(k) === thread) this.map.delete(k)
  }

  private threads(): Map<string, Thread[]> {
    if (this.cache) return this.cache
    const replies = new Map<string, Reply[]>()
    this.map.forEach((v, k) => {
      const i = k.indexOf('|r/')
      if (i < 0) return
      const r = v as StoredReply
      const thread = k.slice(0, i)
      const list = replies.get(thread) ?? []
      list.push({ id: k.slice(i + 3), author: { id: r.u, name: r.n }, at: r.t, text: r.x })
      replies.set(thread, list)
    })
    const out = new Map<string, Thread[]>()
    this.map.forEach((v, k) => {
      if (!k.endsWith('|at')) return
      const id = k.slice(0, -3)
      const sheetId = splitSheetKey(id)[0]
      const [rowId, colId] = v as StoredAt
      const row = this.wb.rowIndex(sheetId, rowId)
      const col = this.wb.colIndex(sheetId, colId)
      const list = replies.get(id)
      if (row === undefined || col === undefined || !list) return
      const threads = out.get(sheetId) ?? []
      threads.push({ id, sheetId, row, col, resolved: this.map.get(`${id}|done`) === true, replies: orderReplies(list) })
      out.set(sheetId, threads)
    })
    // Oldest thread first, and the same order for everyone.
    for (const threads of out.values()) threads.sort((a, b) => a.replies[0]!.at - b.replies[0]!.at || (a.id < b.id ? -1 : 1))
    return (this.cache = out)
  }

  /** Every thread on a sheet, resolved ones included, oldest first. */
  list(sheetId: string): Thread[] {
    return this.threads().get(sheetId) ?? []
  }

  /** The threads on one cell. Usually one; two people commenting on a bare cell at once make two. */
  at(sheetId: string, row: number, col: number): Thread[] {
    return this.list(sheetId).filter((t) => t.row === row && t.col === col)
  }

  get(id: string): Thread | undefined {
    return this.list(splitSheetKey(id)[0]).find((t) => t.id === id)
  }

  /** Open a thread on a cell with a first comment. Returns its id. */
  add(sheetId: string, row: number, col: number, author: Author, text: string, at = Date.now()): string | undefined {
    const wb = this.wb
    const rowId = wb.rowId(sheetId, row)
    const colId = wb.colId(sheetId, col)
    if (rowId === undefined || colId === undefined || text.trim() === '') return undefined
    const id = sheetKey(sheetId, wb.newId())
    wb.batch(() => {
      this.map.set(`${id}|at`, [rowId, colId] satisfies StoredAt)
      this.map.set(`${id}|r/${wb.newId()}`, { u: author.id, n: author.name, t: at, x: text } satisfies StoredReply)
    })
    return id
  }

  /** Add a reply. Replying to a resolved thread reopens it. */
  reply(id: string, author: Author, text: string, at = Date.now()): void {
    if (!this.map.has(`${id}|at`) || text.trim() === '') return
    this.wb.batch(() => {
      this.map.set(`${id}|r/${this.wb.newId()}`, { u: author.id, n: author.name, t: at, x: text } satisfies StoredReply)
      if (this.map.has(`${id}|done`)) this.map.delete(`${id}|done`)
    })
  }

  /** Change the text of one comment. */
  edit(id: string, replyId: string, text: string): void {
    const k = `${id}|r/${replyId}`
    const r = this.map.get(k) as StoredReply | undefined
    if (r && text.trim() !== '' && r.x !== text) this.wb.batch(() => this.map.set(k, { ...r, x: text }))
  }

  /** Remove one comment. Removing the last one removes the thread. */
  removeReply(id: string, replyId: string): void {
    const thread = this.get(id)
    if (!thread?.replies.some((r) => r.id === replyId)) return
    this.wb.batch(() => (thread.replies.length <= 1 ? this.drop(id) : this.map.delete(`${id}|r/${replyId}`)))
  }

  resolve(id: string, resolved: boolean): void {
    if (!this.map.has(`${id}|at`)) return
    this.wb.batch(() => {
      if (resolved) this.map.set(`${id}|done`, true)
      else if (this.map.has(`${id}|done`)) this.map.delete(`${id}|done`)
    })
  }

  /** Delete a whole thread. */
  remove(id: string): void {
    if (this.map.has(`${id}|at`)) this.wb.batch(() => this.drop(id))
  }
}
