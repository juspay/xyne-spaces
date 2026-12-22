import { inMenu, type UiFeature } from '@xyne-sheets/react'
import { Notes } from './model'
import './notes.css'

/** Notes in the UI: a corner marker on cells that have one, a popover on the active cell, menu entries. */
export const notesFeature: UiFeature = {
  id: 'notes',
  commands(ctx) {
    return inMenu('Insert', this.menu!(ctx)).map((c) => ({ ...c, icon: 'note' as const }))
  },
  menu({ wb, sheetId, active, readOnly }) {
    if (readOnly) return []
    const notes = wb.use(Notes)
    const has = notes.get(sheetId, active.row, active.col) !== undefined
    return has ? [{ label: 'Delete note', run: () => notes.set(sheetId, active.row, active.col, null) }] : [{ label: 'Add note', run: () => notes.set(sheetId, active.row, active.col, '') }]
  },
  paint(g, view, { wb }) {
    g.fillStyle = '#e37400'
    for (const n of wb.use(Notes).all()) {
      if (n.sheetId !== view.sheetId || n.row < view.rows[0] || n.row > view.rows[1] || n.col < view.cols[0] || n.col > view.cols[1]) continue
      const b = view.rectOf(n.row, n.col)
      g.beginPath()
      g.moveTo(b.x + b.w - 8, b.y)
      g.lineTo(b.x + b.w - 1, b.y)
      g.lineTo(b.x + b.w - 1, b.y + 7)
      g.closePath()
      g.fill()
    }
  },
  layer({ wb, sheetId, active, readOnly }, geo) {
    const notes = wb.use(Notes)
    const text = notes.get(sheetId, active.row, active.col)
    if (text === undefined) return null
    const cell = geo.rectOf({ r1: active.row, c1: active.col, r2: active.row, c2: active.col })
    return (
      <textarea
        className="ys-note"
        aria-label="Note"
        style={{ left: cell.left + cell.width + 4, top: cell.top }}
        value={text}
        readOnly={readOnly}
        placeholder="Write a note"
        autoFocus={text === ''}
        onChange={(e) => notes.set(sheetId, active.row, active.col, e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
    )
  },
}
