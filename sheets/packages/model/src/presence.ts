import { normRange, type RangePos } from '@xyne-sheets/core'
import type { Workbook } from './workbook'

/** The subset of y-protocols' Awareness this package relies on. */
export interface AwarenessLike {
  clientID: number
  getStates(): Map<number, Record<string, unknown>>
  setLocalStateField(field: string, value: unknown): void
  on(event: 'change', cb: () => void): void
  off(event: 'change', cb: () => void): void
}

export interface PresenceUser {
  name: string
  color: string
}

export interface Peer {
  clientId: number
  user: PresenceUser
  sheetId: string
  /** Their selection, resolved to where those cells are now. */
  range: RangePos
  active: { row: number; col: number }
}

interface SharedSelection {
  s: string
  /** [rowId, colId] of the active cell, the anchor corner and the far corner. */
  c: [string, string]
  a: [string, string]
  b: [string, string]
}

/**
 * Who is where. Selections are published as row/column ids, not positions, so
 * a collaborator's cursor stays on the cell they are editing when someone
 * else inserts a row above it.
 */
export class Presence {
  constructor(
    private readonly wb: Workbook,
    private readonly awareness: AwarenessLike,
  ) {}

  setUser(user: PresenceUser): void {
    this.awareness.setLocalStateField('user', user)
  }

  setSelection(sheetId: string, active: { row: number; col: number }, range: RangePos): void {
    const id = (row: number, col: number): [string, string] | undefined => {
      const r = this.wb.rowId(sheetId, row)
      const c = this.wb.colId(sheetId, col)
      return r === undefined || c === undefined ? undefined : [r, c]
    }
    const c = id(active.row, active.col)
    const a = id(range.r1, range.c1)
    const b = id(range.r2, range.c2)
    if (!c || !a || !b) return
    const sel: SharedSelection = { s: sheetId, c, a, b }
    this.awareness.setLocalStateField('sel', sel)
  }

  peers(): Peer[] {
    const out: Peer[] = []
    this.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.awareness.clientID) return
      const sel = state.sel as SharedSelection | undefined
      const user = state.user as PresenceUser | undefined
      if (!sel || !user) return
      const pos = ([r, c]: [string, string]) => {
        const row = this.wb.rowIndex(sel.s, r)
        const col = this.wb.colIndex(sel.s, c)
        return row === undefined || col === undefined ? undefined : { row, col }
      }
      const active = pos(sel.c)
      const a = pos(sel.a)
      const b = pos(sel.b)
      if (!active) return
      out.push({ clientId, user, sheetId: sel.s, active, range: a && b ? normRange(a.row, a.col, b.row, b.col) : normRange(active.row, active.col, active.row, active.col) })
    })
    return out
  }

  subscribe(fn: () => void): () => void {
    this.awareness.on('change', fn)
    return () => this.awareness.off('change', fn)
  }
}
