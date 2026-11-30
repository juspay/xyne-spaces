import { useEffect, useRef, useState } from 'react'
import { findCells, replaceCells, type FindMatch, type FindOptions, type Workbook } from '@xyne-sheets/model'
import type { FeatureContext, UiFeature } from '../feature'
import { Icon } from '../icons'
import { cellSelection } from '../Grid'

interface FindState {
  open: boolean
  query: string
  options: FindOptions
}
const CLOSED: FindState = { open: false, query: '', options: {} }
const KEY = 'find'

function FindPanel({ wb, ctx, find, setFind }: { wb: Workbook; ctx: FeatureContext; find: FindState; setFind(next: FindState): void }) {
  const [replacement, setReplacement] = useState('')
  const [note, setNote] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const { sheetId, active, readOnly } = ctx
  const matches = findCells(wb, sheetId, find.query, find.options)
  const here = matches.findIndex((m) => m.row === active.row && m.col === active.col)
  const set = (patch: Partial<FindState>) => (setFind({ ...find, ...patch }), setNote(''))
  const option = (name: keyof FindOptions, label: string) => (
    <label className="ys-find-check">
      <input type="checkbox" checked={find.options[name] === true} onChange={(e) => set({ options: { ...find.options, [name]: e.target.checked } })} />
      {label}
    </label>
  )
  const go = (m: FindMatch | undefined) => {
    if (!m) return
    ctx.select(cellSelection(m.row, m.col))
    ctx.reveal(m.row, m.col)
  }
  const step = (by: 1 | -1) => {
    if (matches.length === 0) return
    if (here >= 0) return go(matches[(here + by + matches.length) % matches.length])
    // Not on a match: the nearest one after (or before) the cursor, in reading order.
    const after = matches.findIndex((m) => m.row > active.row || (m.row === active.row && m.col > active.col))
    go(by === 1 ? matches[after < 0 ? 0 : after] : matches[(after < 0 ? matches.length : after) - 1] ?? matches[matches.length - 1])
  }
  const replace = (targets: FindMatch[]) => {
    const { changed, refused } = replaceCells(wb, targets, find.query, replacement, find.options)
    setNote(`${changed === 0 ? 'Nothing replaced' : `Replaced in ${changed} ${changed === 1 ? 'cell' : 'cells'}`}${refused.length ? `; ${refused.length} refused by validation` : ''}.`)
    return changed
  }

  return (
    <aside className="ys-find" aria-label="Find and replace" onKeyDown={(e) => (e.key === 'Escape' && (setFind(CLOSED), ctx.focusGrid()), e.stopPropagation())}>
      <header>
        <strong>Find and replace</strong>
        <button aria-label="Close find and replace" onClick={() => (setFind(CLOSED), ctx.focusGrid())}>
          ×
        </button>
      </header>
      <label>
        Find
        <input ref={input} aria-label="Find" spellCheck={false} value={find.query} onChange={(e) => set({ query: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && step(e.shiftKey ? -1 : 1)} />
      </label>
      <label>
        Replace with
        <input aria-label="Replace with" spellCheck={false} readOnly={readOnly} value={replacement} onChange={(e) => (setReplacement(e.target.value), setNote(''))} />
      </label>
      {option('matchCase', 'Match case')}
      {option('wholeCell', 'Match entire cell contents')}
      {option('formulas', 'Search within formulas')}
      <div className="ys-find-status" role="status">
        {note || (find.query === '' ? '' : matches.length === 0 ? 'No matches' : here >= 0 ? `${here + 1} of ${matches.length}` : `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`)}
      </div>
      <div className="ys-find-row">
        <button disabled={matches.length === 0} onClick={() => step(-1)}>
          Previous
        </button>
        <button disabled={matches.length === 0} onClick={() => step(1)}>
          Next
        </button>
        {!readOnly && (
          <>
            <button
              disabled={here < 0}
              onClick={() => {
                const next = matches[(here + 1) % matches.length]
                const changed = replace([matches[here]!])
                // Move on, unless the replaced cell was the only match.
                if (changed && matches.length > 1) go(next)
              }}
            >
              Replace
            </button>
            <button disabled={matches.length === 0} onClick={() => replace(matches)}>
              Replace all
            </button>
          </>
        )}
      </div>
    </aside>
  )
}

/** Find and replace: Ctrl+F or the toolbar opens a panel; matches are tinted on the grid. */
export const findFeature: UiFeature = {
  id: 'find',
  toolbar({ state }) {
    const [find, setFind] = state<FindState>(KEY, CLOSED)
    return (
      <button aria-label="Find" aria-pressed={find.open} onClick={() => setFind(find.open ? CLOSED : { ...find, open: true })} title="Find and replace (Ctrl+F)">
        <Icon name="search" />
      </button>
    )
  },
  commands({ state }) {
    const [find, setFind] = state<FindState>(KEY, CLOSED)
    return [{ menu: 'Edit', label: 'Find and replace', hint: 'Ctrl+F', run: () => setFind({ ...find, open: true }) }]
  },
  shortcut(key, _shift, { state }) {
    if (key !== 'f' && key !== 'h') return false
    const [find, setFind] = state<FindState>(KEY, CLOSED)
    setFind({ ...find, open: true })
    return true
  },
  panel(ctx) {
    const [find, setFind] = ctx.state<FindState>(KEY, CLOSED)
    return find.open ? <FindPanel wb={ctx.wb} ctx={ctx} find={find} setFind={setFind} /> : null
  },
  paint(g, view, { wb, state, active }) {
    const [find] = state<FindState>(KEY, CLOSED)
    if (!find.open || find.query === '') return
    for (const m of findCells(wb, view.sheetId, find.query, find.options)) {
      if (m.row < view.rows[0] || m.row > view.rows[1] || m.col < view.cols[0] || m.col > view.cols[1]) continue
      const b = view.rectOf(m.row, m.col)
      if (b.w <= 0 || b.h <= 0) continue
      const current = m.row === active.row && m.col === active.col
      g.fillStyle = current ? 'rgba(255, 150, 0, 0.42)' : 'rgba(255, 213, 0, 0.36)'
      g.fillRect(b.x, b.y, b.w - 1, b.h - 1)
    }
  },
}
