import { useState } from 'react'
import { formatA1Range, parseA1Range } from '@xyne-sheets/core'
import { type FeatureContext, type UiFeature, Icon } from '@xyne-sheets/react'
import { mayEdit } from './index'
import { Protection } from './model'
import './protect.css'

function ProtectPanel({ ctx, close }: { ctx: FeatureContext; close(): void }) {
  const { wb, sheetId, range, user, readOnly } = ctx
  const protection = wb.use(Protection)
  const list = protection.list(sheetId)
  const [draft, setDraft] = useState<{ range: string; description: string } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const d = draft ?? { range: formatA1Range(range), description: '' }
  const add = () => {
    const target = parseA1Range(d.range.trim())
    if (!target) return setProblem('Enter the range to protect, for example B2:D20.')
    protection.add(sheetId, target, d.description.trim(), [user.id])
    setDraft(null)
    setProblem(null)
  }
  return (
    <aside className="ys-protect" aria-label="Protected ranges">
      <header>
        <strong>Protected ranges</strong>
        <button aria-label="Close protected ranges" onClick={close}>
          ×
        </button>
      </header>
      <p className="ys-protect-caveat">Protection stops accidental edits in this app. It is not a security boundary: anyone who can edit the document can still change these cells with other tools.</p>
      <ul aria-label="Protected ranges on this sheet">
        {list.map((p) => {
          const mine = mayEdit(p.editors, user.id)
          return (
            <li key={p.id}>
              <button className="ys-protect-jump" onClick={() => (ctx.select({ active: { row: p.range.r1, col: p.range.c1 }, anchor: { row: p.range.r1, col: p.range.c1 }, focus: { row: p.range.r2, col: p.range.c2 } }), ctx.reveal(p.range.r1, p.range.c1))} title="Select this range">
                <span>{p.description || 'Protected range'}</span>
                <small>
                  {formatA1Range(p.range)} · {mine ? 'you can edit' : 'locked for you'}
                </small>
              </button>
              {!readOnly && mine && (
                <button aria-label={`Remove protection from ${formatA1Range(p.range)}`} onClick={() => protection.remove(p.id)}>
                  ×
                </button>
              )}
            </li>
          )
        })}
        {list.length === 0 && <li className="ys-protect-none">Nothing is protected on this sheet.</li>}
      </ul>
      {!readOnly && (
        <form aria-label="Protect a range" onSubmit={(e) => (e.preventDefault(), add())} onKeyDown={(e) => e.stopPropagation()}>
          <h4>Protect a range</h4>
          <label>
            Range
            <input aria-label="Range to protect" spellCheck={false} value={d.range} onChange={(e) => (setDraft({ ...d, range: e.target.value }), setProblem(null))} />
          </label>
          <label>
            Description
            <input aria-label="Protection description" placeholder="Why it is protected" value={d.description} onChange={(e) => setDraft({ ...d, description: e.target.value })} />
          </label>
          <p className="ys-protect-who">Only you ({user.name}) will be able to edit it.</p>
          {problem && (
            <p className="ys-protect-problem" role="alert">
              {problem}
            </p>
          )}
          <button type="submit" className="ys-protect-primary">
            Protect
          </button>
        </form>
      )}
    </aside>
  )
}

/** Protected ranges: a panel to manage them and a hatch over the cells that are locked for you. */
export const protectFeature: UiFeature = {
  id: 'protect',
  toolbar({ wb, user, state }) {
    // Every render says who is editing, so the guard always asks about the right person.
    wb.use(Protection).setUser(user.id)
    const [open, setOpen] = state('protect.open', false)
    return (
      <button aria-label="Protect" aria-pressed={open} onClick={() => setOpen(!open)} title="Protect ranges from accidental edits">
        <Icon name="lock" />
      </button>
    )
  },
  commands({ state }) {
    const [open, setOpen] = state('protect.open', false)
    return [{ menu: 'Data', label: 'Protected ranges', icon: 'lock', checked: open, run: () => setOpen(!open) }]
  },
  panel(ctx) {
    const [open, setOpen] = ctx.state('protect.open', false)
    return open ? <ProtectPanel ctx={ctx} close={() => setOpen(false)} /> : null
  },
  menu({ wb, sheetId, range, user, readOnly }) {
    if (readOnly) return []
    return [{ label: 'Protect range', run: () => void wb.use(Protection).add(sheetId, range, '', [user.id]) }]
  },
  paint(g, view, { wb, user }) {
    const list = wb.use(Protection).list(view.sheetId)
    for (const p of list) {
      const r1 = Math.max(p.range.r1, view.rows[0])
      const r2 = Math.min(p.range.r2, view.rows[1])
      const c1 = Math.max(p.range.c1, view.cols[0])
      const c2 = Math.min(p.range.c2, view.cols[1])
      if (r1 > r2 || c1 > c2) continue
      const a = view.rectOf(r1, c1)
      const b = view.rectOf(r2, c2)
      const x = a.x
      const y = a.y
      const w = b.x + b.w - a.x
      const h = b.y + b.h - a.y
      const locked = !mayEdit(p.editors, user.id)
      g.save()
      g.beginPath()
      g.rect(x, y, w, h)
      g.clip()
      // Diagonal hatch: dense and grey where you cannot edit, faint where you can.
      g.strokeStyle = locked ? 'rgba(95, 99, 104, 0.34)' : 'rgba(26, 115, 232, 0.16)'
      g.lineWidth = 1
      g.beginPath()
      for (let d = -h; d < w; d += locked ? 7 : 12) {
        g.moveTo(x + d, y + h)
        g.lineTo(x + d + h, y)
      }
      g.stroke()
      g.restore()
    }
  },
}
