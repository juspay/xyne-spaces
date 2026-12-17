import { useState } from 'react'
import { formatA1 } from '@xyne-sheets/core'
import type { Workbook } from '@xyne-sheets/model'
import { cellSelection, type FeatureContext, type GridGeometry, type UiFeature, Icon, inMenu } from '@xyne-sheets/react'
import { initial, timeAgo, type Author } from './index'
import { Comments, type Thread } from './model'
import './comments.css'

const GOLD = '#f9ab00'

/** One thread: its comments, a box to reply, and resolve / delete. */
function ThreadCard({ wb, thread, user, readOnly }: { wb: Workbook; thread: Thread; user: Author; readOnly: boolean }) {
  const comments = wb.use(Comments)
  const [draft, setDraft] = useState('')
  const now = Date.now()
  const send = () => {
    if (draft.trim() === '') return
    comments.reply(thread.id, user, draft.trim())
    setDraft('')
  }
  return (
    <section className={`ys-thread${thread.resolved ? ' ys-thread-resolved' : ''}`} aria-label={`Comment thread on ${formatA1(thread.row, thread.col)}`}>
      {thread.resolved && <div className="ys-thread-state">Resolved</div>}
      <ol>
        {thread.replies.map((r) => (
          <li key={r.id}>
            <span className="ys-thread-avatar" aria-hidden="true">
              {initial(r.author.name)}
            </span>
            <div className="ys-thread-body">
              <div className="ys-thread-meta">
                <strong>{r.author.name}</strong>
                <time dateTime={new Date(r.at).toISOString()}>{timeAgo(r.at, now)}</time>
                {!readOnly && r.author.id === user.id && (
                  <button aria-label={`Delete comment by ${r.author.name}`} title="Delete this comment" onClick={() => comments.removeReply(thread.id, r.id)}>
                    ×
                  </button>
                )}
              </div>
              <p>{r.text}</p>
            </div>
          </li>
        ))}
      </ol>
      {!readOnly && (
        <form
          onSubmit={(e) => (e.preventDefault(), send())}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (send(), e.preventDefault())
            e.stopPropagation()
          }}
        >
          <textarea aria-label="Reply" placeholder={thread.resolved ? 'Reply to reopen' : 'Reply'} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="ys-thread-actions">
            <button type="submit" className="ys-thread-primary" disabled={draft.trim() === ''}>
              Reply
            </button>
            <button type="button" onClick={() => comments.resolve(thread.id, !thread.resolved)}>
              {thread.resolved ? 'Reopen' : 'Resolve'}
            </button>
            <button type="button" className="ys-thread-danger" onClick={() => comments.remove(thread.id)}>
              Delete thread
            </button>
          </div>
        </form>
      )}
    </section>
  )
}

/** The box that starts a thread on a cell. */
function NewThread({ wb, sheetId, row, col, user, done }: { wb: Workbook; sheetId: string; row: number; col: number; user: Author; done(): void }) {
  const [draft, setDraft] = useState('')
  const send = () => {
    if (draft.trim() === '') return
    wb.use(Comments).add(sheetId, row, col, user, draft.trim())
    done()
  }
  return (
    <section className="ys-thread" aria-label={`New comment on ${formatA1(row, col)}`}>
      <form
        onSubmit={(e) => (e.preventDefault(), send())}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (send(), e.preventDefault())
          if (e.key === 'Escape') done()
          e.stopPropagation()
        }}
      >
        <textarea aria-label="Comment" placeholder="Comment" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="ys-thread-actions">
          <button type="submit" className="ys-thread-primary" disabled={draft.trim() === ''}>
            Comment
          </button>
          <button type="button" onClick={done}>
            Cancel
          </button>
        </div>
      </form>
    </section>
  )
}

function CommentsLayer({ ctx, geo }: { ctx: FeatureContext; geo: GridGeometry }) {
  const { wb, sheetId, active, user, readOnly } = ctx
  const [composing, setComposing] = ctx.state<string | null>('comments.new', null)
  const here = wb.use(Comments).at(sheetId, active.row, active.col)
  const want = `${sheetId}/${active.row}/${active.col}`
  const cell = geo.rectOf({ r1: active.row, c1: active.col, r2: active.row, c2: active.col })
  // Resolved threads stay out of the way unless there is nothing else on the cell.
  const open = here.filter((t) => !t.resolved)
  const shown = open.length > 0 ? open : composing === want ? [] : here
  if (shown.length === 0 && composing !== want) return null
  return (
    <div className="ys-threads" style={{ left: cell.left + cell.width + 6, top: cell.top }}>
      {shown.map((t) => (
        <ThreadCard key={t.id} wb={wb} thread={t} user={user} readOnly={readOnly} />
      ))}
      {composing === want && !readOnly && <NewThread wb={wb} sheetId={sheetId} row={active.row} col={active.col} user={user} done={() => (setComposing(null), ctx.focusGrid())} />}
    </div>
  )
}

function CommentsPanel({ ctx, close }: { ctx: FeatureContext; close(): void }) {
  const { wb, sheetId, user, readOnly } = ctx
  const all = wb.use(Comments).list(sheetId)
  const [showResolved, setShowResolved] = useState(false)
  const list = all.filter((t) => showResolved || !t.resolved)
  const resolved = all.filter((t) => t.resolved).length
  return (
    <aside className="ys-comments" aria-label="Comments">
      <header>
        <strong>Comments</strong>
        <button aria-label="Close comments" onClick={close}>
          ×
        </button>
      </header>
      {resolved > 0 && (
        <label className="ys-comments-check">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
          Show resolved ({resolved})
        </label>
      )}
      {list.length === 0 && <p className="ys-comments-none">No {resolved > 0 && !showResolved ? 'open ' : ''}comments on this sheet.</p>}
      {list.map((t) => (
        <div key={t.id} className="ys-comments-item">
          <button className="ys-comments-jump" onClick={() => (ctx.select(cellSelection(t.row, t.col)), ctx.reveal(t.row, t.col))} title="Go to this cell">
            {formatA1(t.row, t.col)}
          </button>
          <ThreadCard wb={wb} thread={t} user={user} readOnly={readOnly} />
        </div>
      ))}
    </aside>
  )
}

/** Comment threads: a mark on the cell, the thread beside the active cell, and a panel listing them all. */
export const commentsFeature: UiFeature = {
  id: 'comments',
  toolbar({ wb, sheetId, state }) {
    const [open, setOpen] = state('comments.open', false)
    const n = wb.use(Comments).list(sheetId).filter((t) => !t.resolved).length
    return (
      <button className="ys-badged" aria-label={`Comments${n > 0 ? ` (${n})` : ''}`} aria-pressed={open} onClick={() => setOpen(!open)} title="Comment threads on this sheet">
        <Icon name="comment" />
        {n > 0 && <span className="ys-badge">{n}</span>}
      </button>
    )
  },
  commands(ctx) {
    const [open, setOpen] = ctx.state('comments.open', false)
    const badge = ctx.wb.use(Comments).list(ctx.sheetId).filter((t) => !t.resolved).length
    return [...inMenu('Insert', this.menu!(ctx)), { menu: 'View', label: 'Comments', icon: 'comment', badge, checked: open, run: () => setOpen(!open) }]
  },
  menu({ sheetId, active, readOnly, state }) {
    if (readOnly) return []
    const [, setComposing] = state<string | null>('comments.new', null)
    return [{ label: 'Comment', run: () => setComposing(`${sheetId}/${active.row}/${active.col}`) }]
  },
  shortcut(key, shift, { sheetId, active, readOnly, state }) {
    // Ctrl+Alt+M in Sheets; Alt is not reported here, so Ctrl+Shift+M.
    if (key !== 'm' || !shift || readOnly) return false
    state<string | null>('comments.new', null)[1](`${sheetId}/${active.row}/${active.col}`)
    return true
  },
  panel(ctx) {
    const [open, setOpen] = ctx.state('comments.open', false)
    return open ? <CommentsPanel ctx={ctx} close={() => setOpen(false)} /> : null
  },
  paint(g, view, { wb }) {
    for (const t of wb.use(Comments).list(view.sheetId)) {
      if (t.resolved || t.row < view.rows[0] || t.row > view.rows[1] || t.col < view.cols[0] || t.col > view.cols[1]) continue
      const b = view.rectOf(t.row, t.col)
      if (b.w <= 0 || b.h <= 0) continue
      // A gold corner, larger than a note's so the two can be told apart when a cell has both.
      g.fillStyle = GOLD
      g.beginPath()
      g.moveTo(b.x + b.w - 11, b.y)
      g.lineTo(b.x + b.w - 1, b.y)
      g.lineTo(b.x + b.w - 1, b.y + 10)
      g.closePath()
      g.fill()
    }
  },
  layer(ctx, geo) {
    return <CommentsLayer ctx={ctx} geo={geo} />
  },
}
