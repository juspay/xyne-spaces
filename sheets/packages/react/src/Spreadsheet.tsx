import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { colToLetters, formatA1, formatA1Range, formatGeneral, isError, parseA1Range, quoteSheetName, type Scalar } from '@ysheet/core'
import { Names, type Presence, type Workbook } from '@ysheet/model'
import type { FeatureContext, UiFeature } from './feature'
import { formattingFeature } from './features/formatting'
import { findFeature } from './features/find'
import { cleanupFeature, freezeFeature, hideFeature, mergeFeature, sortFeature, structureFeature } from './features/grid'
import { gridGeometry } from './render'
import { Grid, cellSelection, selectionRange, type EditState, type GridHandle, type Selection } from './Grid'

const ANONYMOUS = { id: 'anonymous', name: 'Anonymous' }

/** The features every grid wants. Hosts extend or replace this list. */
export const gridFeatures: UiFeature[] = [structureFeature, hideFeature, formattingFeature, mergeFeature, sortFeature, cleanupFeature, freezeFeature, findFeature]

export interface SpreadsheetProps {
  workbook: Workbook
  presence?: Presence
  readOnly?: boolean
  /** Shown at the right of the status bar, e.g. a connection indicator. */
  status?: ReactNode
  /** File name (without extension) used when exporting. */
  title?: string
  /** What the toolbar, menus and side panel offer. Defaults to `gridFeatures`. */
  features?: UiFeature[]
  /** Who is using the sheet: a stable id and a display name from the host application. */
  user?: { id: string; name: string }
}

/**
 * The spreadsheet shell for one workbook: grid, formula bar, sheet tabs and status bar.
 * Everything else is contributed by `features`. Collaboration, persistence and auth are the host's concern.
 */
export function Spreadsheet({ workbook: wb, presence, readOnly = false, status, title = 'workbook', features = gridFeatures, user = ANONYMOUS }: SpreadsheetProps) {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [sheetId, setSheetId] = useState(() => wb.sheetIds[0] ?? '')
  const [selections, setSelections] = useState<Record<string, Selection>>({})
  const [edit, setEdit] = useState<EditState | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [uiState, setUiState] = useState<Record<string, unknown>>({})
  const grid = useRef<GridHandle>(null)

  useEffect(() => wb.subscribe(bump), [wb])
  useEffect(() => presence?.subscribe(bump), [presence])

  // The active sheet can be deleted by someone else; fall back to the first one.
  const activeId = wb.sheetIds.includes(sheetId) ? sheetId : (wb.sheetIds[0] ?? '')
  useEffect(() => {
    if (activeId !== sheetId) setSheetId(activeId)
  }, [activeId, sheetId])

  const rowCount = wb.rowCount(activeId)
  const colCount = wb.colCount(activeId)
  // Rows and columns can vanish under the selection (remote delete, undo); keep it on the grid.
  const selection = useMemo(() => {
    const s = selections[activeId] ?? cellSelection(0, 0)
    const fit = (p: { row: number; col: number }) => ({ row: Math.max(0, Math.min(rowCount - 1, p.row)), col: Math.max(0, Math.min(colCount - 1, p.col)) })
    return { active: fit(s.active), anchor: fit(s.anchor), focus: fit(s.focus) }
  }, [selections, activeId, rowCount, colCount])
  const setSelection = useCallback((s: Selection) => setSelections((all) => ({ ...all, [activeId]: s })), [activeId])
  const range = selectionRange(selection)
  const { row, col } = selection.active

  const ctx: FeatureContext = {
    wb,
    sheetId: activeId,
    selection,
    range,
    active: selection.active,
    readOnly,
    user,
    title,
    select: setSelection,
    showSheet: setSheetId,
    focusGrid: () => grid.current?.focus(),
    reveal: (r, c) => grid.current?.reveal(r, c),
    report: setError,
    state: <T,>(key: string, initial: T) => [(key in uiState ? uiState[key] : initial) as T, (value: T) => setUiState((all) => ({ ...all, [key]: value }))],
  }

  // ---------- status bar summary ----------

  const summary = useMemo(() => {
    if (range.r1 === range.r2 && range.c1 === range.c2) return null
    const ref = formatA1Range(range)
    const count = wb.engine.evaluate(activeId, `COUNT(${ref})`)
    if (typeof count !== 'number' || count === 0) {
      const all = wb.engine.evaluate(activeId, `COUNTA(${ref})`)
      return typeof all === 'number' && all > 0 ? `Count: ${all}` : null
    }
    const show = (v: Scalar) => (typeof v === 'number' ? formatGeneral(parseFloat(v.toPrecision(10))) : isError(v) ? v.error : '')
    return `Sum: ${show(wb.engine.evaluate(activeId, `SUM(${ref})`))}   Average: ${show(wb.engine.evaluate(activeId, `AVERAGE(${ref})`))}   Count: ${count}`
    // Recomputed on every render; the workbook subscription re-renders when values change.
  }, [wb, activeId, range.r1, range.c1, range.r2, range.c2, wb.engine.getValue(activeId, row, col), edit === null]) // eslint-disable-line react-hooks/exhaustive-deps

  const derived = wb.isDerived(activeId, row, col)
  let panel: ReactNode = null
  for (const f of features) if ((panel = f.panel?.(ctx) ?? null)) break

  const peers = presence?.peers() ?? []
  const barText = edit ? edit.text : wb.getInput(activeId, row, col)

  if (!activeId) return <div className="ysheet ys-empty">This workbook has no sheets yet.</div>

  return (
    <div className="ysheet">
      <div className="ys-toolbar" role="toolbar" aria-label="Formatting">
        <button title="Undo (Ctrl+Z)" aria-label="Undo" disabled={readOnly || !wb.canUndo} onClick={() => (wb.undo(), grid.current?.focus())}>
          <ArrowIcon />
        </button>
        <button title="Redo (Ctrl+Y)" aria-label="Redo" disabled={readOnly || !wb.canRedo} onClick={() => (wb.redo(), grid.current?.focus())}>
          <ArrowIcon flip />
        </button>
        {features.map((f) => {
          const node = f.toolbar?.(ctx)
          return node ? (
            <span className="ys-group" key={f.id}>
              <span className="ys-sep" />
              {node}
            </span>
          ) : null
        })}
        <span className="ys-grow" />
        {features.map((f) => {
          const node = f.toolbarEnd?.(ctx)
          return node ? (
            <span className="ys-group" key={f.id}>
              {node}
            </span>
          ) : null
        })}
      </div>

      {error && (
        <div className="ys-error" role="alert">
          {error}
          <button aria-label="Dismiss" onClick={() => setError(null)}>
            ×
          </button>
        </div>
      )}

      <div className="ys-formula">
        <NameBox
          value={formatA1Range(range)}
          onJump={(text) => {
            let r = parseA1Range(text.trim())
            if (!r) {
              // Not an address: a defined name. Jump to it if it exists, otherwise name the selection.
              const name = text.trim()
              if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) return false
              const names = wb.use(Names)
              const known = names.list().find((n) => n.name.toLowerCase() === name.toLowerCase())
              if (!known) {
                if (readOnly) return false
                const abs = (row: number, col: number) => `$${colToLetters(col)}$${row + 1}`
                names.set(name, `${quoteSheetName(wb.sheetName(activeId) ?? '')}!${abs(range.r1, range.c1)}${range.r1 === range.r2 && range.c1 === range.c2 ? '' : `:${abs(range.r2, range.c2)}`}`, activeId)
                grid.current?.focus()
                return true
              }
              const m = /^(?:(.+)!)?([^!]+)$/.exec(known.formula)
              const target = m ? parseA1Range(m[2]!.replace(/\$/g, '')) : null
              if (!m || !target) return false
              const sheet = m[1] === undefined ? activeId : wb.sheetIdByName(m[1].replace(/^'|'$/g, '').replace(/''/g, "'"))
              if (sheet === undefined) return false
              if (sheet !== activeId) {
                setSheetId(sheet)
                setSelections((all) => ({ ...all, [sheet]: { active: { row: target.r1, col: target.c1 }, anchor: { row: target.r1, col: target.c1 }, focus: { row: target.r2, col: target.c2 } } }))
                return true
              }
              r = target
            }
            if (!readOnly) wb.ensureSize(activeId, r.r2 + 1, r.c2 + 1)
            setSelection({ active: { row: r.r1, col: r.c1 }, anchor: { row: r.r1, col: r.c1 }, focus: { row: r.r2, col: r.c2 } })
            grid.current?.reveal(r.r1, r.c1)
            grid.current?.focus()
            return true
          }}
        />
        <span className="ys-fx">fx</span>
        <input
          className="ys-formula-input"
          data-ysheet="formula-input"
          aria-label="Formula bar"
          spellCheck={false}
          readOnly={readOnly || derived}
          value={barText}
          onFocus={() => {
            if (!edit && !readOnly && !derived) setEdit({ row, col, text: wb.getInput(activeId, row, col) })
          }}
          onChange={(e) => setEdit({ row: edit?.row ?? row, col: edit?.col ?? col, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (grid.current?.commitEdit('down'), e.preventDefault())
            else if (e.key === 'Tab') (grid.current?.commitEdit('right'), e.preventDefault())
            else if (e.key === 'Escape') (grid.current?.cancelEdit(), e.preventDefault())
          }}
        />
      </div>

      <div className="ys-body">
      <Grid
        ref={grid}
        key={activeId}
        wb={wb}
        sheetId={activeId}
        selection={selection}
        onSelect={setSelection}
        edit={edit}
        onEdit={setEdit}
        presence={presence}
        readOnly={readOnly}
        menu={features.flatMap((f) => f.menu?.(ctx) ?? [])}
        onShortcut={(key, shift) => features.some((f) => f.shortcut?.(key, shift, ctx) ?? false)}
        painters={features.flatMap((f) => (f.paint ? [(g, view) => f.paint!(g, view, ctx)] : []))}
        onReject={setError}
      >
        {features.map((f) => {
          const node = f.layer?.(ctx, gridGeometry(wb, activeId))
          return node ? <div key={f.id}>{node}</div> : null
        })}
      </Grid>
      {panel}
      </div>

      <div className="ys-footer">
        <div className="ys-tabs" role="tablist">
          {wb.sheetIds.map((id) =>
            renaming === id ? (
              <input
                key={id}
                className="ys-tab-rename"
                autoFocus
                defaultValue={wb.sheetName(id)}
                onFocus={(e) => e.target.select()}
                onBlur={(e) => (wb.renameSheet(id, e.target.value), setRenaming(null))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                  if (e.key === 'Escape') setRenaming(null)
                }}
              />
            ) : (
              <div key={id} role="tab" aria-selected={id === activeId} className="ys-tab" onClick={() => (grid.current?.commitEdit('none'), setSheetId(id))} onDoubleClick={() => !readOnly && setRenaming(id)} title="Double-click to rename">
                {wb.sheetName(id)}
                {id === activeId && wb.sheetIds.length > 1 && !readOnly && (
                  <button
                    className="ys-tab-close"
                    aria-label={`Delete ${wb.sheetName(id)}`}
                    title="Delete sheet"
                    onClick={(e) => {
                      e.stopPropagation()
                      if (window.confirm(`Delete "${wb.sheetName(id)}"? You can undo this.`)) wb.removeSheet(id)
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ),
          )}
          {!readOnly && (
            <button className="ys-tab-add" aria-label="Add sheet" title="Add sheet" onClick={() => setSheetId(wb.addSheet())}>
              +
            </button>
          )}
        </div>
        <span className="ys-grow" />
        {!readOnly && (
          <button className="ys-text" title="Append 1000 rows" onClick={() => wb.ensureSize(activeId, rowCount + 1000, colCount)}>
            + 1000 rows
          </button>
        )}
        {summary && <span className="ys-summary">{summary}</span>}
        {peers.length > 0 && (
          <span className="ys-peers" aria-label="Collaborators">
            {peers.map((p) => (
              <span
                key={p.clientId}
                className="ys-peer"
                style={{ background: p.user.color }}
                title={`${p.user.name} — ${wb.sheetName(p.sheetId) ?? ''}!${formatA1(p.active.row, p.active.col)}`}
                onClick={() => {
                  if (wb.sheetIds.includes(p.sheetId)) setSheetId(p.sheetId)
                  setSelections((all) => ({ ...all, [p.sheetId]: cellSelection(p.active.row, p.active.col) }))
                }}
              >
                {p.user.name.slice(0, 1).toUpperCase()}
              </span>
            ))}
          </span>
        )}
        {status}
      </div>
    </div>
  )
}

function NameBox({ value, onJump }: { value: string; onJump(text: string): boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      className="ys-namebox"
      data-ysheet="name-box"
      aria-label="Cell address"
      spellCheck={false}
      value={draft ?? value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && onJump(e.currentTarget.value)) setDraft(null)
        if (e.key === 'Escape') (setDraft(null), e.currentTarget.blur())
      }}
    />
  )
}

function ArrowIcon({ flip }: { flip?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" style={flip ? { transform: 'scaleX(-1)' } : undefined}>
      <path d="M6.5 3 3 6.5 6.5 10M3.3 6.5H9a4 4 0 0 1 0 8H6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
