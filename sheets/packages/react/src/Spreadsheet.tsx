import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { colToLetters, formatA1, formatA1Range, formatGeneral, isError, parseA1Range, quoteSheetName, type Scalar } from '@xyne-sheets/core'
import { Names, type Presence, type Workbook } from '@xyne-sheets/model'
import type { Command, FeatureContext, MenuItem, UiFeature } from './feature'
import { Icon } from './icons'
import { formattingFeature } from './features/formatting'
import { findFeature } from './features/find'
import { cleanupFeature, freezeFeature, hideFeature, mergeFeature, sortFeature, structureFeature } from './features/grid'
import { gridGeometry, type Theme } from './render'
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
  /** The document's name: shown in the title row and used as the file name when exporting. */
  title?: string
  /**
   * Called when the user renames the document. The name belongs to the host (it is usually also what a file
   * list shows), so the host stores it and passes it back as `title`. Without this the name cannot be edited.
   */
  onTitleChange?: (title: string) => void
  /** What the toolbar, menus and side panel offer. Defaults to `gridFeatures`. */
  features?: UiFeature[]
  /** Who is using the sheet: a stable id and a display name from the host application. */
  user?: { id: string; name: string }
  /** Colours and font of the grid's canvas. */
  theme?: Theme
  /** Asks before a sheet is deleted. Defaults to `window.confirm`. */
  confirm?: (message: string) => boolean | Promise<boolean>
  /**
   * The host draws the title row, toolbar, formula bar, tabs and right-click menu itself: the built-in ones are
   * left out and this is called on every render with what they would have used. Grid, panels and layers stay.
   */
  chrome?: (shell: Shell) => { top?: ReactNode; bottom?: ReactNode }
}

/** What the built-in chrome uses, for a host that draws its own. */
export interface Shell {
  ctx: FeatureContext
  /** The menu bar's commands by menu, undo and redo included. Each gives focus back to the grid. */
  menus: { name: string; items: Command[] }[]
  /** Right-click entries for the selection. */
  menuItems: MenuItem[]
  /** Where the last right-click was, in viewport coordinates, until the host calls `closeMenu`. */
  menuAt: { x: number; y: number } | null
  closeMenu(): void
  formula: { value: string; readOnly: boolean; onFocus(): void; onChange(text: string): void; onKeyDown(e: KeyboardEvent<HTMLInputElement>): void }
  /** The selection in A1 text. */
  address: string
  /** Go to an address or defined name; an unknown name names the selection. False when the text is neither. */
  jump(text: string): boolean
  /** Sum, average and count of the selection, or null for one cell. */
  summary: string | null
  error: string | null
}

/**
 * The spreadsheet shell for one workbook: grid, formula bar, sheet tabs and status bar.
 * Everything else is contributed by `features`. Collaboration, persistence and auth are the host's concern.
 */
export function Spreadsheet({ workbook: wb, presence, readOnly = false, status, title = 'workbook', onTitleChange, features = gridFeatures, user = ANONYMOUS, theme, confirm = (m) => window.confirm(m), chrome }: SpreadsheetProps) {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [sheetId, setSheetId] = useState(() => wb.sheetIds[0] ?? '')
  const [selections, setSelections] = useState<Record<string, Selection>>({})
  const [edit, setEdit] = useState<EditState | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [titling, setTitling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uiState, setUiState] = useState<Record<string, unknown>>({})
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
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

  // The menu bar: the shell's own two commands, then whatever the features list, grouped by menu.
  const commands: Command[] = [
    { menu: 'Edit', label: 'Undo', hint: 'Ctrl+Z', disabled: readOnly || !wb.canUndo, run: () => wb.undo() },
    { menu: 'Edit', label: 'Redo', hint: 'Ctrl+Y', disabled: readOnly || !wb.canRedo, run: () => wb.redo() },
    ...(onTitleChange ? [{ menu: 'File', label: 'Rename', disabled: readOnly, run: () => setTitling(true) }] : []),
    ...features.flatMap((f) => f.commands?.(ctx) ?? []),
  ]
  const canRename = !!onTitleChange && !readOnly
  const menus = [...new Set([...MENU_ORDER, ...commands.map((c) => c.menu)])]
    .map((name) => ({ name, items: commands.filter((c) => c.menu === name) }))
    .filter((m) => m.items.length > 0)
    .map((m) => ({ ...m, items: m.items.map((c) => ({ ...c, run: () => (c.run(), grid.current?.focus()) })) }))

  const jump = (text: string): boolean => {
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
  }

  const formula: Shell['formula'] = {
    value: barText,
    readOnly: readOnly || derived,
    onFocus: () => {
      if (!edit && !readOnly && !derived) setEdit({ row, col, text: wb.getInput(activeId, row, col) })
    },
    onChange: (text) => setEdit({ row: edit?.row ?? row, col: edit?.col ?? col, text }),
    onKeyDown: (e) => {
      if (e.key === 'Enter') (grid.current?.commitEdit('down'), e.preventDefault())
      else if (e.key === 'Tab') (grid.current?.commitEdit('right'), e.preventDefault())
      else if (e.key === 'Escape') (grid.current?.cancelEdit(), e.preventDefault())
    },
  }
  const removeSheet = async (id: string) => {
    if (await confirm(`Delete "${wb.sheetName(id)}"? You can undo this.`)) wb.removeSheet(id)
  }
  const menuItems = features.flatMap((f) => f.menu?.(ctx) ?? [])

  if (!activeId) return <div className="xyne-sheets ys-empty">This workbook has no sheets yet.</div>

  const body = (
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
        menu={menuItems}
        onShortcut={(key, shift) => features.some((f) => f.shortcut?.(key, shift, ctx) ?? false)}
        painters={features.flatMap((f) => (f.paint ? [(g, view) => f.paint!(g, view, ctx)] : []))}
        onReject={setError}
        theme={theme}
        onMenu={chrome && setMenuAt}
      >
        {features.map((f) => {
          const node = f.layer?.(ctx, gridGeometry(wb, activeId))
          return node ? <div key={f.id}>{node}</div> : null
        })}
      </Grid>
      {panel}
    </div>
  )

  if (chrome) {
    const shell: Shell = {
      ctx,
      menus,
      menuItems: menuItems.map((m) => ({ ...m, run: () => (m.run(), grid.current?.focus()) })),
      menuAt,
      closeMenu: () => setMenuAt(null),
      formula,
      address: formatA1Range(range),
      jump,
      summary,
      error,
    }
    const { top, bottom } = chrome(shell)
    // The host's chrome sits outside `.xyne-sheets` so this package's button and input rules do not reach it.
    return (
      <>
        {top}
        <div className="xyne-sheets" style={{ flex: '1 1 0', minHeight: 0 }}>
          {body}
        </div>
        {bottom}
      </>
    )
  }

  return (
    <div className="xyne-sheets">
      <div className="ys-header">
        <span className="ys-logo" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 26 26">
            <rect x="3" y="2" width="20" height="22" rx="3" fill="currentColor" />
            <path d="M7.5 9h11v9h-11zM7.5 13.5h11M13 9v9" fill="none" stroke="#fff" strokeWidth="1.5" />
          </svg>
        </span>
        <div className="ys-header-main">
          {titling && canRename ? (
            <TitleInput
              title={title}
              onDone={(next) => {
                setTitling(false)
                if (next && next !== title) onTitleChange(next)
                grid.current?.focus()
              }}
            />
          ) : canRename ? (
            <button className="ys-title ys-title-button" title="Rename" aria-label={`Rename ${title}`} onClick={() => setTitling(true)}>
              {title}
            </button>
          ) : (
            <div className="ys-title" title={title}>
              {title}
            </div>
          )}
          <MenuBar menus={menus} />
        </div>
        <span className="ys-grow" />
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
        {features.map((f) => {
          const node = f.toolbarEnd?.(ctx)
          return node ? (
            <span className="ys-group" key={f.id}>
              {node}
            </span>
          ) : null
        })}
      </div>

      <div className="ys-toolbar-row">
      <div className="ys-toolbar" role="toolbar" aria-label="Formatting">
        <button title="Undo (Ctrl+Z)" aria-label="Undo" disabled={readOnly || !wb.canUndo} onClick={() => (wb.undo(), grid.current?.focus())}>
          <Icon name="undo" />
        </button>
        <button title="Redo (Ctrl+Y)" aria-label="Redo" disabled={readOnly || !wb.canRedo} onClick={() => (wb.redo(), grid.current?.focus())}>
          <Icon name="redo" />
        </button>
        <span className="ys-sep" />
        {features.map((f) => {
          const node = f.toolbar?.(ctx)
          return node ? (
            <span className="ys-group" key={f.id}>
              {node}
            </span>
          ) : null
        })}
      </div>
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
          onJump={jump}
        />
        <span className="ys-fx">fx</span>
        <input
          className="ys-formula-input"
          data-xyne-sheets="formula-input"
          aria-label="Formula bar"
          spellCheck={false}
          readOnly={formula.readOnly}
          value={formula.value}
          onFocus={formula.onFocus}
          onChange={(e) => formula.onChange(e.target.value)}
          onKeyDown={formula.onKeyDown}
        />
      </div>

      {body}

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
                      void removeSheet(id)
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
      data-xyne-sheets="name-box"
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

const MENU_ORDER = ['File', 'Edit', 'View', 'Insert', 'Format', 'Data']

const MAX_TITLE = 200

/** The document's name while it is being edited. Enter or leaving the field keeps the text; Escape drops it. */
function TitleInput({ title, onDone }: { title: string; onDone: (next: string | null) => void }) {
  const [text, setText] = useState(title)
  const cancelled = useRef(false)
  return (
    <input
      className="ys-title ys-title-input"
      aria-label="Document name"
      autoFocus
      maxLength={MAX_TITLE}
      value={text}
      // Wide enough for the text, as the name is when it is not being edited.
      style={{ width: `${Math.min(60, Math.max(8, text.length + 2))}ch` }}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={() => onDone(cancelled.current ? null : text.trim().replace(/\s+/g, ' ') || null)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') cancelled.current = true
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
    />
  )
}

/** The row of menus under the title. Only the open menu's items are in the document. */
function MenuBar({ menus }: { menus: { name: string; items: Command[] }[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !bar.current?.contains(e.target as Node) && setOpen(null)
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  return (
    <div className="ys-menubar" ref={bar} onKeyDown={(e) => e.key === 'Escape' && setOpen(null)}>
      {menus.map((m) => (
        <span className="ys-menubar-slot" key={m.name}>
          <button className="ys-menubar-button" aria-haspopup="menu" aria-expanded={open === m.name} onClick={() => setOpen(open === m.name ? null : m.name)} onMouseEnter={() => open && setOpen(m.name)}>
            {m.name}
          </button>
          {open === m.name && (
            <div className="ys-menubar-list" role="menu" aria-label={m.name}>
              {m.items.map((c, i) => (
                <button key={i} role="menuitem" disabled={c.disabled} onClick={() => (setOpen(null), c.run())}>
                  <span className="ys-menubar-tick">{c.checked ? '✓' : ''}</span>
                  <span className="ys-menubar-label">{c.label}</span>
                  {c.hint && <span className="ys-menubar-hint">{c.hint}</span>}
                </button>
              ))}
            </div>
          )}
        </span>
      ))}
    </div>
  )
}
