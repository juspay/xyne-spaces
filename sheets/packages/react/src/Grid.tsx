import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, forwardRef, type CSSProperties } from 'react'
import { formatA1, formatValue, normRange, type RangePos } from '@xyne-sheets/core'
import { Clipboard, Formatting, Sizes, View, type CellEdit, type ClipData, type Presence, type Workbook } from '@xyne-sheets/model'
import type { MenuItem } from './feature'
import { HEADER_H, LIGHT, drawFrame, headerWidth, indexAt, type Painter, type Theme } from './render'
import type { ReactNode } from 'react'

export interface Selection {
  /** The cell that receives typing. */
  active: { row: number; col: number }
  /** Where the range was started and where it currently ends. */
  anchor: { row: number; col: number }
  focus: { row: number; col: number }
}

export const selectionRange = (s: Selection): RangePos => normRange(s.anchor.row, s.anchor.col, s.focus.row, s.focus.col)
export const cellSelection = (row: number, col: number): Selection => ({ active: { row, col }, anchor: { row, col }, focus: { row, col } })

export interface EditState {
  row: number
  col: number
  text: string
}

export interface GridHandle {
  focus(): void
  /** Scroll the cell into view. */
  reveal(row: number, col: number): void
  startEdit(text?: string): void
  commitEdit(move?: 'down' | 'right' | 'none'): void
  cancelEdit(): void
}

interface Props {
  wb: Workbook
  sheetId: string
  selection: Selection
  onSelect(sel: Selection): void
  edit: EditState | null
  onEdit(edit: EditState | null): void
  presence?: Presence | undefined
  readOnly?: boolean | undefined
  /** Entries for the right-click menu, contributed by features. */
  menu?: MenuItem[] | undefined
  /** Offered Ctrl/Cmd shortcuts the grid does not handle itself; return true when handled. */
  onShortcut?: ((key: string, shift: boolean) => boolean) | undefined
  /** Extra canvas drawing, contributed by features. */
  painters?: Painter[] | undefined
  /** Elements floated over the cells, in content coordinates, contributed by features. */
  children?: ReactNode
  /** An edit was refused (validation, protection). */
  onReject?: ((reason: string) => void) | undefined
  /** Colours and font of the canvas. Defaults to `LIGHT`. */
  theme?: Theme | undefined
  /** The host draws the right-click menu: called with the pointer in viewport coordinates instead of showing the built-in one. */
  onMenu?: ((at: { x: number; y: number }) => void) | undefined
}

type Drag =
  | { kind: 'select' }
  | { kind: 'fill'; from: RangePos }
  | { kind: 'resize'; axis: 'col' | 'row'; index: number; start: number; size: number }
  | null

const POINT_MODE_RE = /[=+\-*/^&(,:<>]$/

/**
 * The interactive grid: a canvas for painting, a transparent scroller on top
 * of it for native scrolling and pointer input, and a textarea that appears
 * over the active cell while editing. Everything else is the workbook's job.
 */
export const Grid = forwardRef<GridHandle, Props>(function Grid({ wb, sheetId, selection, onSelect, edit, onEdit, presence, readOnly, menu: menuItems = [], onShortcut, painters, children, onReject, theme = LIGHT, onMenu }, ref) {
  const sizes = wb.use(Sizes)
  const view = wb.use(View)
  const fmt = wb.use(Formatting)
  const clipboard = wb.use(Clipboard)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [fillPreview, setFillPreview] = useState<RangePos | null>(null)
  const [copied, setCopied] = useState<{ sheetId: string; range: RangePos } | null>(null)
  const [cursor, setCursor] = useState('cell')
  const drag = useRef<Drag>(null)
  const clip = useRef<{ text: string; data: ClipData; sheetId: string; range: RangePos; cut: boolean } | null>(null)
  const raf = useRef(0)
  // The paint loop reads the latest props through this ref instead of re-subscribing on every change.
  const live = useRef({ selection, edit, fillPreview, sheetId, painters, theme, copied })
  live.current = { selection, edit, fillPreview, sheetId, painters, theme, copied }

  const headerW = headerWidth(wb.rowCount(sheetId))
  const range = selectionRange(selection)

  // ---------- painting ----------

  const paint = useCallback(() => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const canvas = canvasRef.current
      const scroller = scrollerRef.current
      const ctx = canvas?.getContext('2d')
      if (!canvas || !scroller || !ctx || !wb.sheetIds.includes(live.current.sheetId)) return
      const s = live.current
      drawFrame(ctx, {
        wb,
        sheetId: s.sheetId,
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        scrollX: scroller.scrollLeft,
        scrollY: scroller.scrollTop,
        dpr: window.devicePixelRatio || 1,
        headerW: headerWidth(wb.rowCount(s.sheetId)),
        selection: selectionRange(s.selection),
        active: s.selection.active,
        editing: s.edit,
        fillPreview: s.fillPreview,
        copied: s.copied?.sheetId === s.sheetId ? s.copied.range : null,
        peers: presence?.peers() ?? [],
        theme: s.theme,
        ...(s.painters?.length ? { painters: s.painters } : {}),
      })
    })
  }, [wb, presence])

  useLayoutEffect(() => {
    const el = scrollerRef.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useLayoutEffect(() => {
    const canvas = canvasRef.current!
    const dpr = window.devicePixelRatio || 1
    // The canvas also covers the scroller's scrollbar, so size it from its own box, not the scroller's.
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr))
    paint()
  }, [size, paint])

  useEffect(() => {
    const offWb = wb.subscribe(paint)
    const offPresence = presence?.subscribe(paint)
    return () => {
      offWb()
      offPresence?.()
      cancelAnimationFrame(raf.current)
    }
  }, [wb, presence, paint])

  useEffect(paint)

  useEffect(() => {
    presence?.setSelection(sheetId, selection.active, range)
  }, [presence, sheetId, selection]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- geometry ----------

  const rows = sizes.offsets(sheetId, 'rows')
  const cols = sizes.offsets(sheetId, 'cols')
  const nRows = rows.length - 1
  const nCols = cols.length - 1
  const frozen = view.frozen(sheetId)
  const frozenRows = Math.max(0, Math.min(frozen.rows, nRows - 1))
  const frozenCols = Math.max(0, Math.min(frozen.cols, nCols - 1))
  const frozenW = cols[frozenCols]!
  const frozenH = rows[frozenRows]!

  const hit = (clientX: number, clientY: number) => {
    const el = scrollerRef.current!
    const b = el.getBoundingClientRect()
    const x = clientX - b.left
    const y = clientY - b.top
    // Frozen rows and columns do not scroll, so pointer positions inside them map straight to the sheet.
    const sx = x - headerW < frozenW ? x - headerW : x - headerW + el.scrollLeft
    const sy = y - HEADER_H < frozenH ? y - HEADER_H : y - HEADER_H + el.scrollTop
    return { x, y, sx, sy, row: indexAt(rows, sy), col: indexAt(cols, sx), inColHeader: y < HEADER_H, inRowHeader: x < headerW }
  }

  const reveal = useCallback(
    (row: number, col: number) => {
      const el = scrollerRef.current
      if (!el) return
      const r = wb.use(Sizes).offsets(sheetId, 'rows')
      const c = wb.use(Sizes).offsets(sheetId, 'cols')
      const hw = headerWidth(wb.rowCount(sheetId))
      const viewW = el.clientWidth - hw
      const viewH = el.clientHeight - HEADER_H
      const fz = wb.use(View).frozen(sheetId)
      const fw = c[Math.min(fz.cols, c.length - 2)]!
      const fh = r[Math.min(fz.rows, r.length - 2)]!
      // Frozen cells are always on screen; others must clear the frozen band.
      if (col >= fz.cols) {
        if (c[col]! - fw < el.scrollLeft) el.scrollLeft = c[col]! - fw
        else if (c[col + 1]! > el.scrollLeft + viewW) el.scrollLeft = c[col + 1]! - viewW
      }
      if (row >= fz.rows) {
        if (r[row]! - fh < el.scrollTop) el.scrollTop = r[row]! - fh
        else if (r[row + 1]! > el.scrollTop + viewH) el.scrollTop = r[row + 1]! - viewH
      }
    },
    [wb, sheetId],
  )

  const select = useCallback(
    (sel: Selection, scroll = true) => {
      onSelect(sel)
      if (scroll) reveal(sel.focus.row, sel.focus.col)
    },
    [onSelect, reveal],
  )

  // ---------- editing ----------

  const startEdit = useCallback(
    (text?: string) => {
      if (readOnly) return
      const { row, col } = live.current.selection.active
      if (wb.isDerived(sheetId, row, col)) return // pivot output is computed; edit the source or the pivot panel
      onEdit({ row, col, text: text ?? wb.getInput(sheetId, row, col) })
      reveal(row, col)
    },
    [wb, sheetId, onEdit, readOnly, reveal],
  )

  const commitEdit = useCallback(
    (move: 'down' | 'right' | 'up' | 'left' | 'none' = 'none') => {
      const e = live.current.edit
      if (e) {
        if (e.text !== wb.getInput(sheetId, e.row, e.col)) {
          const refused = wb.setCellInput(sheetId, e.row, e.col, e.text)
          if (refused) onReject?.(refused)
        }
        onEdit(null)
      }
      const { row, col } = e ?? live.current.selection.active
      const next = {
        row: Math.max(0, Math.min(wb.rowCount(sheetId) - 1, row + (move === 'down' ? 1 : move === 'up' ? -1 : 0))),
        col: Math.max(0, Math.min(wb.colCount(sheetId) - 1, col + (move === 'right' ? 1 : move === 'left' ? -1 : 0))),
      }
      select(cellSelection(next.row, next.col))
      scrollerRef.current?.focus({ preventScroll: true })
    },
    [wb, sheetId, onEdit, select],
  )

  const cancelEdit = useCallback(() => {
    onEdit(null)
    scrollerRef.current?.focus({ preventScroll: true })
  }, [onEdit])

  useImperativeHandle(ref, () => ({ focus: () => scrollerRef.current?.focus({ preventScroll: true }), reveal, startEdit, commitEdit, cancelEdit }), [reveal, startEdit, commitEdit, cancelEdit])

  // Focus the in-cell editor when editing starts from the grid (not when typing in the formula bar).
  const editingCell = edit ? `${edit.row}:${edit.col}` : null
  useEffect(() => {
    const el = editorRef.current
    if (!el || !editingCell) return
    if (document.activeElement?.getAttribute('data-xyne-sheets') === 'formula-input') return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editingCell])

  // ---------- pointer ----------

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return
    setMenu(null)
    const h = hit(e.clientX, e.clientY)
    const el = scrollerRef.current!
    if (e.target === editorRef.current) return

    // Column / row resize: grab the border in the header.
    if (h.inColHeader && !h.inRowHeader) {
      const near = Math.abs(cols[h.col + 1]! - h.sx) <= 4 ? h.col : h.col > 0 && Math.abs(cols[h.col]! - h.sx) <= 4 ? h.col - 1 : -1
      if (near >= 0 && !readOnly) {
        drag.current = { kind: 'resize', axis: 'col', index: near, start: e.clientX, size: cols[near + 1]! - cols[near]! }
        el.setPointerCapture(e.pointerId)
        return
      }
    }
    if (h.inRowHeader && !h.inColHeader) {
      const near = Math.abs(rows[h.row + 1]! - h.sy) <= 3 ? h.row : h.row > 0 && Math.abs(rows[h.row]! - h.sy) <= 3 ? h.row - 1 : -1
      if (near >= 0 && !readOnly) {
        drag.current = { kind: 'resize', axis: 'row', index: near, start: e.clientY, size: rows[near + 1]! - rows[near]! }
        el.setPointerCapture(e.pointerId)
        return
      }
    }

    // Point mode: while typing a formula, clicking a cell inserts its address.
    const ed = live.current.edit
    if (ed && ed.text.startsWith('=') && POINT_MODE_RE.test(ed.text) && !h.inColHeader && !h.inRowHeader) {
      e.preventDefault()
      onEdit({ ...ed, text: ed.text + formatA1(h.row, h.col) })
      return
    }
    if (ed) commitEdit('none')

    // Fill handle at the bottom-right corner of the selection.
    const fx = cols[range.c2 + 1]!
    const fy = rows[range.r2 + 1]!
    if (!readOnly && !h.inColHeader && !h.inRowHeader && Math.abs(h.sx - fx) <= 6 && Math.abs(h.sy - fy) <= 6) {
      drag.current = { kind: 'fill', from: range }
      el.setPointerCapture(e.pointerId)
      e.preventDefault()
      return
    }

    let sel: Selection
    if (h.inColHeader && h.inRowHeader) sel = { active: { row: 0, col: 0 }, anchor: { row: 0, col: 0 }, focus: { row: nRows - 1, col: nCols - 1 } }
    else if (h.inColHeader) {
      const from = e.shiftKey ? selection.anchor.col : h.col
      sel = { active: { row: 0, col: from }, anchor: { row: 0, col: from }, focus: { row: nRows - 1, col: h.col } }
    } else if (h.inRowHeader) {
      const from = e.shiftKey ? selection.anchor.row : h.row
      sel = { active: { row: from, col: 0 }, anchor: { row: from, col: 0 }, focus: { row: h.row, col: nCols - 1 } }
    } else if (e.shiftKey) sel = { ...selection, focus: { row: h.row, col: h.col } }
    else sel = cellSelection(h.row, h.col)
    onSelect(sel)
    drag.current = { kind: 'select' }
    el.setPointerCapture(e.pointerId)
    el.focus({ preventScroll: true })
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const h = hit(e.clientX, e.clientY)
    const d = drag.current
    if (!d) {
      const overCol = h.inColHeader && !h.inRowHeader && (Math.abs(cols[h.col + 1]! - h.sx) <= 4 || (h.col > 0 && Math.abs(cols[h.col]! - h.sx) <= 4))
      const overRow = h.inRowHeader && !h.inColHeader && (Math.abs(rows[h.row + 1]! - h.sy) <= 3 || (h.row > 0 && Math.abs(rows[h.row]! - h.sy) <= 3))
      const overFill = !h.inColHeader && !h.inRowHeader && Math.abs(h.sx - cols[range.c2 + 1]!) <= 6 && Math.abs(h.sy - rows[range.r2 + 1]!) <= 6
      setCursor(overCol ? 'col-resize' : overRow ? 'row-resize' : overFill ? 'crosshair' : h.inColHeader || h.inRowHeader ? 'default' : 'cell')
      return
    }
    if (d.kind === 'resize') {
      if (d.axis === 'col') sizes.setColWidth(sheetId, d.index, d.size + e.clientX - d.start)
      else sizes.setRowHeight(sheetId, d.index, d.size + e.clientY - d.start)
    } else if (d.kind === 'select') {
      const focus = { row: h.inColHeader ? selection.focus.row : h.row, col: h.inRowHeader ? selection.focus.col : h.col }
      if (focus.row !== selection.focus.row || focus.col !== selection.focus.col) select({ ...selection, focus })
    } else if (d.kind === 'fill') {
      // Extend along whichever axis the pointer has moved further.
      const f = d.from
      const down = h.row > f.r2 ? h.row - f.r2 : 0
      const rightBy = h.col > f.c2 ? h.col - f.c2 : 0
      setFillPreview(down === 0 && rightBy === 0 ? null : down >= rightBy ? { ...f, r2: h.row } : { ...f, c2: h.col })
    }
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    scrollerRef.current?.releasePointerCapture(e.pointerId)
    if (d?.kind === 'resize') wb.stopUndoCapture()
    if (d?.kind === 'fill' && fillPreview) {
      clipboard.paste(sheetId, d.from.r1, d.from.c1, clipboard.copy(sheetId, d.from), fillPreview)
      onSelect({ active: selection.active, anchor: { row: fillPreview.r1, col: fillPreview.c1 }, focus: { row: fillPreview.r2, col: fillPreview.c2 } })
    }
    setFillPreview(null)
  }

  // ---------- keyboard ----------

  /** Ctrl+Arrow: jump to the edge of the current block of data, like Excel. */
  const jump = (row: number, col: number, dr: number, dc: number) => {
    const filled = (r: number, c: number) => wb.getValue(sheetId, r, c) !== null
    const inside = (r: number, c: number) => r >= 0 && c >= 0 && r < nRows && c < nCols
    let r = row + dr
    let c = col + dc
    if (!inside(r, c)) return { row, col }
    if (filled(row, col) && filled(r, c)) {
      while (inside(r + dr, c + dc) && filled(r + dr, c + dc)) (r += dr), (c += dc)
    } else {
      while (inside(r + dr, c + dc) && !filled(r, c)) (r += dr), (c += dc)
    }
    return { row: r, col: c }
  }

  const move = (dr: number, dc: number, extend: boolean, toEdge: boolean) => {
    const from = extend ? selection.focus : selection.active
    const to = toEdge ? jump(from.row, from.col, Math.sign(dr), Math.sign(dc)) : { row: Math.max(0, Math.min(nRows - 1, from.row + dr)), col: Math.max(0, Math.min(nCols - 1, from.col + dc)) }
    // Hidden rows and columns take no room; step over them rather than park the cursor where it cannot be seen.
    const shown = (offsets: Float64Array, i: number) => offsets[i + 1]! > offsets[i]!
    const skip = (offsets: Float64Array, i: number, step: number, n: number) => {
      let j = i
      while (j + step >= 0 && j + step < n && !shown(offsets, j)) j += step
      if (shown(offsets, j)) return j
      // Ran into the edge: come back to the nearest visible one on the other side.
      for (j = i; j >= 0 && j < n; j -= step) if (shown(offsets, j)) return j
      return i
    }
    if (dr !== 0) to.row = skip(rows, to.row, Math.sign(dr), nRows)
    if (dc !== 0) to.col = skip(cols, to.col, Math.sign(dc), nCols)
    select(extend ? { ...selection, focus: to } : cellSelection(to.row, to.col))
  }

  const fillFromEdge = (dir: 'down' | 'right') => {
    const src = dir === 'down' ? { ...range, r2: range.r1 } : { ...range, c2: range.c1 }
    clipboard.paste(sheetId, range.r1, range.c1, clipboard.copy(sheetId, src), range)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== scrollerRef.current) return
    const mod = e.metaKey || e.ctrlKey
    const pageRows = Math.max(1, Math.floor((size.h - HEADER_H) / 24) - 1)
    const key = e.key
    if (mod) {
      const k = key.toLowerCase()
      if (k === 'z') (e.shiftKey ? wb.redo() : wb.undo(), e.preventDefault())
      else if (k === 'y') (wb.redo(), e.preventDefault())
      else if (k === 'a') (onSelect({ active: selection.active, anchor: { row: 0, col: 0 }, focus: { row: nRows - 1, col: nCols - 1 } }), e.preventDefault())
      else if (!readOnly && k === 'd') (fillFromEdge('down'), e.preventDefault())
      else if (!readOnly && k === 'r') (fillFromEdge('right'), e.preventDefault())
      else if (key.startsWith('Arrow')) {
        move(key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0, key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0, e.shiftKey, true)
        e.preventDefault()
      } else if (key === 'Home') (select(cellSelection(0, 0)), e.preventDefault())
      else if (onShortcut?.(k, e.shiftKey)) e.preventDefault()
      return
    }
    switch (key) {
      case 'ArrowDown':
        move(1, 0, e.shiftKey, false)
        break
      case 'ArrowUp':
        move(-1, 0, e.shiftKey, false)
        break
      case 'ArrowLeft':
        move(0, -1, e.shiftKey, false)
        break
      case 'ArrowRight':
        move(0, 1, e.shiftKey, false)
        break
      case 'PageDown':
        move(pageRows, 0, e.shiftKey, false)
        break
      case 'PageUp':
        move(-pageRows, 0, e.shiftKey, false)
        break
      case 'Home':
        select(cellSelection(selection.active.row, 0))
        break
      case 'Tab':
        commitEdit(e.shiftKey ? 'left' : 'right')
        break
      case 'Enter':
        if (e.shiftKey) commitEdit('up')
        else startEdit()
        break
      case 'F2':
        startEdit()
        break
      case 'Backspace':
      case 'Delete':
        if (!readOnly) {
          const refused = wb.clearRange(sheetId, range)
          if (refused[0]) onReject?.(refused[0].reason)
        }
        break
      case 'Escape':
        setMenu(null)
        setCopied(null)
        break
      default:
        // Typing a character starts editing and replaces the cell's content.
        if (key.length === 1 && !e.altKey && !readOnly) startEdit(key)
        else return
    }
    e.preventDefault()
  }

  const onEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.altKey) (commitEdit(e.shiftKey ? 'up' : 'down'), e.preventDefault())
    else if (e.key === 'Tab') (commitEdit(e.shiftKey ? 'left' : 'right'), e.preventDefault())
    else if (e.key === 'Escape') (cancelEdit(), e.preventDefault())
    else if (e.key === 'Enter' && e.altKey && edit) {
      onEdit({ ...edit, text: edit.text + '\n' })
      e.preventDefault()
    }
    e.stopPropagation()
  }

  // ---------- clipboard ----------

  const onCopy = (e: React.ClipboardEvent, cut: boolean) => {
    // The event targets the node under the DOM selection (often the spacer), so check focus instead.
    if (document.activeElement !== scrollerRef.current) return
    // Whole-row/column selections copy only the used part.
    const used = wb.usedRange(sheetId)
    const r: RangePos = { ...range, r2: Math.min(range.r2, Math.max(range.r1, used.rows - 1)), c2: Math.min(range.c2, Math.max(range.c1, used.cols - 1)) }
    const lines: string[] = []
    // Hidden and filtered-out rows and columns are left out, so what is copied is what is on screen.
    let skipped = false
    for (let row = r.r1; row <= r.r2; row++) {
      if (rows[row + 1]! <= rows[row]!) {
        skipped = true
        continue
      }
      const cells: string[] = []
      for (let col = r.c1; col <= r.c2; col++) {
        if (cols[col + 1]! <= cols[col]!) {
          skipped = true
          continue
        }
        const text = formatValue(wb.getValue(sheetId, row, col), fmt.getStyle(sheetId, row, col)?.numFmt, { date1904: wb.date1904 })
        cells.push(/[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text)
      }
      lines.push(cells.join('\t'))
    }
    const text = lines.join('\n')
    e.clipboardData.setData('text/plain', text)
    e.preventDefault()
    // Formulas and formatting cannot ride on plain text, so keep a rich copy for pastes that stay in-app.
    // ...unless something was left out: then the plain text is the only faithful copy.
    // A cut moves on paste, as in other spreadsheets: the source stays until then.
    clip.current = skipped ? null : { text, data: clipboard.copy(sheetId, r), sheetId, range: r, cut: cut && !readOnly }
    setCopied(skipped ? null : { sheetId, range })
  }

  const onPaste = (e: React.ClipboardEvent) => {
    if (document.activeElement !== scrollerRef.current || readOnly) return
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    const { row, col } = { row: range.r1, col: range.c1 }
    if (clip.current && clip.current.text === text) {
      const { data: d, cut, sheetId: from, range: src } = clip.current
      const multi = range.r1 !== range.r2 || range.c1 !== range.c2
      wb.batch(() => {
        if (cut) {
          wb.clearRange(from, src)
          fmt.clear(from, src)
        }
        clipboard.paste(sheetId, row, col, d, multi ? range : undefined)
      })
      if (cut) clip.current = null
      setCopied(null)
      const rowsN = multi ? Math.max(d.rows, range.r2 - range.r1 + 1) : d.rows
      const colsN = multi ? Math.max(d.cols, range.c2 - range.c1 + 1) : d.cols
      onSelect({ active: { row, col }, anchor: { row, col }, focus: { row: row + rowsN - 1, col: col + colsN - 1 } })
      return
    }
    setCopied(null)
    const table = parseTsv(text)
    const edits: CellEdit[] = []
    table.forEach((line, dr) => line.forEach((cell, dc) => edits.push({ row: row + dr, col: col + dc, input: cell })))
    wb.setCells(sheetId, edits)
    const h = table.length
    const w = Math.max(1, ...table.map((l) => l.length))
    onSelect({ active: { row, col }, anchor: { row, col }, focus: { row: row + h - 1, col: col + w - 1 } })
  }

  // ---------- context menu ----------

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    const h = hit(e.clientX, e.clientY)
    if (!h.inColHeader && !h.inRowHeader && !(h.row >= range.r1 && h.row <= range.r2 && h.col >= range.c1 && h.col <= range.c2)) onSelect(cellSelection(h.row, h.col))
    if (onMenu) onMenu({ x: e.clientX, y: e.clientY })
    else setMenu({ x: h.x, y: h.y })
  }

  // ---------- editor placement ----------

  let editorStyle: CSSProperties | undefined
  if (edit && edit.row < nRows && edit.col < nCols) {
    const style = fmt.getStyle(sheetId, edit.row, edit.col)
    const lines = edit.text.split('\n')
    const longest = lines.reduce((a, b) => (b.length > a.length ? b : a), '')
    editorStyle = {
      left: headerW + cols[edit.col]! - 1 + (edit.col < frozenCols ? (scrollerRef.current?.scrollLeft ?? 0) : 0),
      top: HEADER_H + rows[edit.row]! - 1 + (edit.row < frozenRows ? (scrollerRef.current?.scrollTop ?? 0) : 0),
      minWidth: cols[edit.col + 1]! - cols[edit.col]! + 1,
      width: Math.min(600, measure(longest, theme.font) + 24),
      height: Math.max(rows[edit.row + 1]! - rows[edit.row]! + 1, lines.length * 18 + 6),
      fontWeight: style?.bold ? 600 : 400,
      fontStyle: style?.italic ? 'italic' : 'normal',
    }
  }

  return (
    <div className="ys-grid">
      <canvas ref={canvasRef} className="ys-canvas" />
      <div
        ref={scrollerRef}
        className="ys-scroller"
        data-xyne-sheets="grid"
        tabIndex={0}
        style={{ cursor }}
        onScroll={paint}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={(e) => {
          const h = hit(e.clientX, e.clientY)
          if (!h.inColHeader && !h.inRowHeader && e.target !== editorRef.current) startEdit()
        }}
        onKeyDown={onKeyDown}
        onCopy={(e) => onCopy(e, false)}
        onCut={(e) => onCopy(e, true)}
        onPaste={onPaste}
        onContextMenu={onContextMenu}
      >
        <div className="ys-spacer" style={{ width: headerW + cols[nCols]!, height: HEADER_H + rows[nRows]! }} />
        {/* Feature layers handle their own input; keep it from reaching the grid underneath. */}
        <div onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
          {children}
        </div>
        {edit && editorStyle && (
          <textarea
            ref={editorRef}
            className="ys-editor"
            data-xyne-sheets="cell-editor"
            style={editorStyle}
            value={edit.text}
            spellCheck={false}
            onChange={(e) => onEdit({ ...edit, text: e.target.value })}
            onKeyDown={onEditorKeyDown}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        )}
      </div>
      {menu && menuItems.length > 0 && (
        <div className="ys-menu" style={{ left: Math.min(menu.x, Math.max(0, size.w - 210)), ...(menu.y > size.h / 2 ? { bottom: size.h - menu.y } : { top: menu.y }) }} role="menu">
          {menuItems.map(({ label, run }) => (
            <button
              key={label}
              role="menuitem"
              onClick={() => {
                run()
                setMenu(null)
                scrollerRef.current?.focus({ preventScroll: true })
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
})

let measureCtx: CanvasRenderingContext2D | null = null
function measure(text: string, family: string): number {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.length * 8
  measureCtx.font = `13px ${family}`
  return measureCtx.measureText(text).width
}

/** Parse clipboard text from a spreadsheet: tab-separated, with quoted cells that may contain newlines. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  const src = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') (cell += '"'), i++
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === '\t') (rows[rows.length - 1]!.push(cell), (cell = ''))
    else if (ch === '\n') (rows[rows.length - 1]!.push(cell), (cell = ''), rows.push([]))
    else cell += ch
  }
  rows[rows.length - 1]!.push(cell)
  return rows
}
