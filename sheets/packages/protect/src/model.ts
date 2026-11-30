import { normRange, type RangePos } from '@xyne-sheets/core'
import { SnapshotParts, posKey, shrinkSpan, sheetKey, splitSheetKey, type Workbook } from '@xyne-sheets/model'
import { mayEdit, refusal } from './index'

/**
 * Protected ranges: cells only some people are meant to edit.
 *
 * Storage: `xyne-sheets.protect`, keyed `sheetId/id`: the ids of two opposite
 * corners, a description, and the ids of the people who may edit.
 *
 * This is a courtesy, not a lock. It stops an edit made through this
 * workbook by someone who is not an editor; it cannot stop a client that
 * writes to the document directly, because nothing between replicas checks
 * what an update contains. Real protection needs the server to refuse such
 * updates.
 */
interface Stored {
  r: [r1: string, c1: string, r2: string, c2: string]
  d: string
  e: string[]
}

export interface ProtectedRange {
  /** `sheetId/id`. */
  id: string
  sheetId: string
  range: RangePos
  description: string
  /** Ids of the people who may edit. */
  editors: string[]
}

interface SavedRange {
  sheet: number
  range: RangePos
  description: string
  editors: string[]
}

export class Protection {
  private readonly map
  /** sheetId -> position -> keys of the protected ranges covering it. */
  private readonly index = new Map<string, Map<number, string[]>>()
  private userId: string | undefined

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<Stored>('xyne-sheets.protect', {
      onChange: () => {
        this.index.clear()
        return 'format'
      },
    })
    wb.hooks.load.add(() => this.index.clear())
    wb.hooks.guard.add((sheetId, row, col) => {
      if (this.map.size === 0) return
      const blocking = this.blocking(sheetId, row, col)
      if (blocking) return refusal(blocking.description)
    })
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      const [a, b] = axis === 'rows' ? [0, 2] : [1, 3]
      for (const [k, def] of [...this.map.entries()]) {
        if (splitSheetKey(k)[0] !== sheetId) continue
        const ends = shrinkSpan(wb, sheetId, axis, def.r[a]!, def.r[b]!, doomed)
        if (!ends) this.map.delete(k)
        else if (ends[0] !== def.r[a] || ends[1] !== def.r[b]) {
          const r = [...def.r] as Stored['r']
          r[a] = ends[0]
          r[b] = ends[1]
          this.map.set(k, { ...def, r })
        }
      }
    })
    wb.hooks.removeSheet.add((sheetId) => {
      for (const k of [...this.map.keys()]) if (splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(SnapshotParts).add({
      key: 'protect',
      save: () => {
        const saved: SavedRange[] = wb.sheetIds.flatMap((id, sheet) => this.list(id).map((p) => ({ sheet, range: p.range, description: p.description, editors: p.editors })))
        return saved.length ? saved : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const p of data as SavedRange[]) {
          const id = sheetIds[p.sheet]
          if (id !== undefined) this.add(id, p.range, p.description, p.editors)
        }
      },
    })
  }

  /** Say who is editing through this workbook. Not shared: every replica sets its own. */
  setUser(userId: string | undefined): void {
    this.userId = userId
  }

  private span(sheetId: string, def: Stored): RangePos | undefined {
    const wb = this.wb
    const r1 = wb.rowIndex(sheetId, def.r[0])
    const c1 = wb.colIndex(sheetId, def.r[1])
    const r2 = wb.rowIndex(sheetId, def.r[2])
    const c2 = wb.colIndex(sheetId, def.r[3])
    return r1 === undefined || c1 === undefined || r2 === undefined || c2 === undefined ? undefined : normRange(r1, c1, r2, c2)
  }

  /** The protected ranges of a sheet, in a stable order. */
  list(sheetId: string): ProtectedRange[] {
    const out: ProtectedRange[] = []
    this.map.forEach((def, id) => {
      if (splitSheetKey(id)[0] !== sheetId) return
      const range = this.span(sheetId, def)
      if (range) out.push({ id, sheetId, range, description: def.d, editors: def.e })
    })
    return out.sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  private covering(sheetId: string, row: number, col: number): ProtectedRange[] {
    if (this.map.size === 0) return []
    let index = this.index.get(sheetId)
    const list = this.list(sheetId)
    if (!index) {
      index = new Map()
      this.index.set(sheetId, index)
      for (const p of list) {
        // Whole columns and rows are common; index up to a bound and test the rest by range.
        if ((p.range.r2 - p.range.r1 + 1) * (p.range.c2 - p.range.c1 + 1) > 50_000) continue
        for (let r = p.range.r1; r <= p.range.r2; r++)
          for (let c = p.range.c1; c <= p.range.c2; c++) {
            const k = posKey(r, c)
            const at = index.get(k)
            if (at) at.push(p.id)
            else index.set(k, [p.id])
          }
      }
    }
    const small = index.get(posKey(row, col)) ?? []
    return list.filter((p) => small.includes(p.id) || ((p.range.r2 - p.range.r1 + 1) * (p.range.c2 - p.range.c1 + 1) > 50_000 && row >= p.range.r1 && row <= p.range.r2 && col >= p.range.c1 && col <= p.range.c2))
  }

  /** The protected ranges covering a cell. */
  at(sheetId: string, row: number, col: number): ProtectedRange[] {
    return this.covering(sheetId, row, col)
  }

  /** The first protected range that stops the current user editing a cell, if any. */
  blocking(sheetId: string, row: number, col: number): ProtectedRange | undefined {
    return this.covering(sheetId, row, col).find((p) => !mayEdit(p.editors, this.userId))
  }

  canEdit(sheetId: string, row: number, col: number): boolean {
    return this.blocking(sheetId, row, col) === undefined
  }

  add(sheetId: string, range: RangePos, description: string, editors: string[]): string {
    const wb = this.wb
    const id = sheetKey(sheetId, wb.newId())
    wb.batch(() => {
      const r = wb.clip(sheetId, range)
      this.map.set(id, { r: [wb.rowId(sheetId, r.r1)!, wb.colId(sheetId, r.c1)!, wb.rowId(sheetId, r.r2)!, wb.colId(sheetId, r.c2)!], d: description, e: [...new Set(editors)] })
    })
    return id
  }

  update(id: string, patch: { range?: RangePos; description?: string; editors?: string[] }): void {
    const def = this.map.get(id)
    if (!def) return
    const wb = this.wb
    const sheetId = splitSheetKey(id)[0]
    wb.batch(() => {
      let r = def.r
      if (patch.range) {
        const c = wb.clip(sheetId, patch.range)
        r = [wb.rowId(sheetId, c.r1)!, wb.colId(sheetId, c.c1)!, wb.rowId(sheetId, c.r2)!, wb.colId(sheetId, c.c2)!]
      }
      this.map.set(id, { r, d: patch.description ?? def.d, e: patch.editors ? [...new Set(patch.editors)] : def.e })
    })
  }

  remove(id: string): void {
    if (this.map.has(id)) this.wb.batch(() => this.map.delete(id))
  }
}
