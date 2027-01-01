import { colToLetters, formatValueEx, isError, type CellStyle, type RangePos, type Scalar } from '@xyne-sheets/core'
import { Formatting, Merges, Sizes, View, type Peer, type Workbook } from '@xyne-sheets/model'

/**
 * Canvas renderer. One function paints one frame from scratch, drawing only
 * the rows and columns that intersect the viewport, so cost depends on the
 * size of the window and not on the size of the sheet.
 */

export const HEADER_H = 24
export const FONT = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
const FONT_FAMILY = FONT.slice(FONT.indexOf(' ') + 1)
const PAD = 5

export interface Theme {
  bg: string
  grid: string
  text: string
  headerBg: string
  headerText: string
  headerActiveBg: string
  headerBorder: string
  accent: string
  selectionFill: string
  error: string
  /** Font family for cells and headers; a cell's own font goes in front of it. */
  font: string
}

export const LIGHT: Theme = {
  bg: '#ffffff',
  grid: '#e3e5e8',
  text: '#1f2328',
  headerBg: '#f6f7f9',
  headerText: '#5b6470',
  headerActiveBg: '#dfe9fb',
  headerBorder: '#d0d4da',
  accent: '#1a73e8',
  selectionFill: 'rgba(26,115,232,0.10)',
  error: '#c5221f',
  font: FONT_FAMILY,
}

export interface Frame {
  wb: Workbook
  sheetId: string
  width: number
  height: number
  scrollX: number
  scrollY: number
  dpr: number
  headerW: number
  selection: RangePos
  active: { row: number; col: number }
  /** Cell being edited in place; its text is hidden under the editor. */
  editing: { row: number; col: number } | null
  /** Marching outline while dragging the fill handle. */
  fillPreview: RangePos | null
  /** Dashed outline around the range on the clipboard, until it is pasted (cut) or dismissed. */
  copied?: RangePos | null
  peers: Peer[]
  theme: Theme
  /** Extra drawing by features, called once per pane after its cells are painted. */
  painters?: Painter[]
}

/** The cells one pane is showing, and where each one is on the canvas. */
export interface PaneView {
  sheetId: string
  rows: [first: number, last: number]
  cols: [first: number, last: number]
  rectOf(row: number, col: number): { x: number; y: number; w: number; h: number }
}

export type Painter = (g: CanvasRenderingContext2D, view: PaneView) => void

/** Where cells are in the scrolling content, for features that float elements over the grid. */
export interface GridGeometry {
  rectOf(range: RangePos): { left: number; top: number; width: number; height: number }
  /** The cell under a point given in the same content coordinates `rectOf` answers in. */
  cellAt(left: number, top: number): { row: number; col: number }
}

export function gridGeometry(wb: Workbook, sheetId: string): GridGeometry {
  const sizes = wb.use(Sizes)
  return {
    rectOf(range) {
      const rows = sizes.offsets(sheetId, 'rows')
      const cols = sizes.offsets(sheetId, 'cols')
      const r2 = Math.min(range.r2 + 1, rows.length - 1)
      const c2 = Math.min(range.c2 + 1, cols.length - 1)
      const left = headerWidth(rows.length - 1) + (cols[range.c1] ?? 0)
      const top = HEADER_H + (rows[range.r1] ?? 0)
      return { left, top, width: (cols[c2] ?? 0) - (cols[range.c1] ?? 0), height: (rows[r2] ?? 0) - (rows[range.r1] ?? 0) }
    },
    cellAt(left, top) {
      const rows = sizes.offsets(sheetId, 'rows')
      const cols = sizes.offsets(sheetId, 'cols')
      return { row: indexAt(rows, top - HEADER_H), col: indexAt(cols, left - headerWidth(rows.length - 1)) }
    },
  }
}

/** Index of the row/column containing pixel offset `x` (binary search over prefix sums). */
export function indexAt(offsets: Float64Array, x: number): number {
  let lo = 0
  let hi = offsets.length - 2
  if (hi < 0) return 0
  if (x <= 0) return 0
  if (x >= offsets[hi + 1]!) return hi
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (offsets[mid]! <= x) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Dark text on a light peer colour, white on a dark one. Only #rrggbb is measured. */
function textOn(color: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color)
  if (!m) return '#fff'
  const n = parseInt(m[1]!, 16)
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 160 ? '#1f2328' : '#fff'
}

export function headerWidth(rowCount: number): number {
  return Math.max(46, String(rowCount).length * 8 + 18)
}

function fontOf(style: CellStyle | undefined, family: string): string {
  if (!style || (!style.bold && !style.italic && !style.fontSize && !style.fontFamily)) return `13px ${family}`
  const size = style.fontSize ? Math.round((style.fontSize * 4) / 3) : 13
  return `${style.italic ? 'italic ' : ''}${style.bold ? '600 ' : ''}${size}px ${style.fontFamily ? `"${style.fontFamily}", ` : ''}${family}`
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const word of para.split(/(\s+)/)) {
      if (line !== '' && ctx.measureText(line + word).width > maxWidth) {
        lines.push(line.trimEnd())
        line = word.trimStart()
      } else line += word
    }
    lines.push(line)
  }
  return lines
}

export function drawFrame(ctx: CanvasRenderingContext2D, f: Frame): void {
  const { wb, sheetId, width, height, headerW, theme } = f
  const sizes = wb.use(Sizes)
  const fmt = wb.use(Formatting)
  const rows = sizes.offsets(sheetId, 'rows')
  const cols = sizes.offsets(sheetId, 'cols')
  const nRows = rows.length - 1
  const nCols = cols.length - 1
  const date1904 = wb.date1904

  ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0)
  ctx.fillStyle = theme.bg
  ctx.fillRect(0, 0, width, height)
  if (nRows === 0 || nCols === 0) return

  // Frozen rows/columns split the grid into up to four panes that scroll independently.
  const frozen = wb.use(View).frozen(sheetId)
  const fr = Math.max(0, Math.min(frozen.rows, nRows - 1))
  const fc = Math.max(0, Math.min(frozen.cols, nCols - 1))
  const fw = cols[fc]!
  const fh = rows[fr]!
  const mainR1 = Math.max(fr, indexAt(rows, f.scrollY + fh))
  const mainR2 = indexAt(rows, f.scrollY + height - HEADER_H)
  const mainC1 = Math.max(fc, indexAt(cols, f.scrollX + fw))
  const mainC2 = indexAt(cols, f.scrollX + width - headerW)

  const pane = (sx: number, sy: number, px: number, py: number, pw: number, ph: number, r1: number, r2: number, c1: number, c2: number): void => {
  if (pw <= 0 || ph <= 0 || r2 < r1 || c2 < c1) return
  // Sheet coordinates -> canvas coordinates.
  const X = (c: number) => headerW + cols[c]! - sx
  const Y = (r: number) => HEADER_H + rows[r]! - sy
  const rect = (r: RangePos) => ({ x: X(r.c1), y: Y(r.r1), w: cols[r.c2 + 1]! - cols[r.c1]!, h: rows[r.r2 + 1]! - rows[r.r1]! })

  ctx.save()
  ctx.beginPath()
  ctx.rect(px, py, pw, ph)
  ctx.clip()
  ctx.fillStyle = theme.bg
  ctx.fillRect(px, py, pw, ph)

  // Grid lines.
  ctx.strokeStyle = theme.grid
  ctx.lineWidth = 1
  ctx.beginPath()
  const right = Math.min(width, X(c2 + 1))
  const bottom = Math.min(height, Y(r2 + 1))
  for (let r = r1; r <= r2 + 1; r++) {
    const y = Math.round(Y(r)) - 0.5
    ctx.moveTo(headerW, y)
    ctx.lineTo(right, y)
  }
  for (let c = c1; c <= c2 + 1; c++) {
    const x = Math.round(X(c)) - 0.5
    ctx.moveTo(x, HEADER_H)
    ctx.lineTo(x, bottom)
  }
  ctx.stroke()

  // Merged regions: their inner cells are skipped and the top-left cell paints the whole area.
  const merges = wb.use(Merges).list(sheetId).filter((m) => m.r1 <= r2 && m.r2 >= r1 && m.c1 <= c2 && m.c2 >= c1)
  const covered = new Map<number, RangePos>()
  for (const m of merges)
    for (let r = Math.max(m.r1, r1); r <= Math.min(m.r2, r2); r++)
      for (let c = Math.max(m.c1, c1); c <= Math.min(m.c2, c2); c++) covered.set(r * nCols + c, m)

  // Pass 1: fills (they hide grid lines, as in Excel). Collect what pass 2 needs.
  interface Item {
    r: number
    c: number
    x: number
    y: number
    w: number
    h: number
    value: Scalar
    style: CellStyle | undefined
  }
  const items: Item[] = []
  const occupied = new Set<number>()
  const visit = (r: number, c: number, area: RangePos | undefined) => {
    const value = wb.getValue(sheetId, r, c)
    const style = fmt.getStyle(sheetId, r, c)
    if (value === null && !style && !area) return
    const b = area ? rect(area) : { x: X(c), y: Y(r), w: cols[c + 1]! - cols[c]!, h: rows[r + 1]! - rows[r]! }
    if (b.w <= 0 || b.h <= 0) return // hidden row or column
    if (style?.fill || area) {
      ctx.fillStyle = style?.fill ?? theme.bg
      ctx.fillRect(Math.round(b.x), Math.round(b.y), Math.round(b.w) - 1, Math.round(b.h) - 1)
    }
    if (value !== null) occupied.add(r * nCols + c)
    items.push({ r, c, ...b, value, style })
  }
  for (let r = r1; r <= r2; r++)
    for (let c = c1; c <= c2; c++) {
      const m = covered.get(r * nCols + c)
      if (!m) visit(r, c, undefined)
    }
  for (const m of merges) visit(m.r1, m.c1, m)

  // Pass 2: text and borders.
  ctx.textBaseline = 'middle'
  for (const it of items) {
    const { style, value } = it
    if (style && (style.borderTop || style.borderRight || style.borderBottom || style.borderLeft)) {
      const edge = (e: CellStyle['borderTop'], x1: number, y1: number, x2: number, y2: number) => {
        if (!e) return
        ctx.strokeStyle = e.color ?? theme.text
        ctx.lineWidth = e.style === 'thick' ? 3 : e.style === 'medium' ? 2 : 1
        ctx.setLineDash(e.style === 'dashed' ? [4, 2] : e.style === 'dotted' ? [1, 2] : [])
        ctx.beginPath()
        ctx.moveTo(Math.round(x1) - 0.5, Math.round(y1) - 0.5)
        ctx.lineTo(Math.round(x2) - 0.5, Math.round(y2) - 0.5)
        ctx.stroke()
      }
      edge(style.borderTop, it.x, it.y, it.x + it.w, it.y)
      edge(style.borderBottom, it.x, it.y + it.h, it.x + it.w, it.y + it.h)
      edge(style.borderLeft, it.x, it.y, it.x, it.y + it.h)
      edge(style.borderRight, it.x + it.w, it.y, it.x + it.w, it.y + it.h)
      ctx.setLineDash([])
    }
    if (value === null || (f.editing && f.editing.row === it.r && f.editing.col === it.c)) continue

    const formatted = formatValueEx(value, style?.numFmt, { date1904 })
    const text = formatted.text
    if (text === '') continue
    ctx.font = fontOf(style, theme.font)
    const align = style?.align ?? (typeof value === 'number' ? 'right' : typeof value === 'boolean' || isError(value) ? 'center' : 'left')
    ctx.fillStyle = isError(value) ? theme.error : (style?.color ?? formatted.color ?? theme.text)

    let clipX = it.x
    let clipW = it.w
    const textW = ctx.measureText(text).width
    const merged = covered.has(it.r * nCols + it.c)
    if (typeof value === 'string' && !style?.wrap && !merged && textW > it.w - 2 * PAD && align === 'left') {
      // Long text spills over empty neighbours to the right, as in Excel.
      let c = it.c + 1
      while (c <= c2 && !occupied.has(it.r * nCols + c) && !covered.has(it.r * nCols + c) && clipW < textW + 2 * PAD) clipW += cols[c + 1]! - cols[c++]!
    }
    ctx.save()
    ctx.beginPath()
    ctx.rect(clipX, it.y, clipW - 1, it.h - 1)
    ctx.clip()
    const lines = style?.wrap ? wrapLines(ctx, text, it.w - 2 * PAD) : text.includes('\n') ? text.split('\n') : [text]
    const lineH = Math.round(parseInt(ctx.font.match(/(\d+)px/)?.[1] ?? '13', 10) * 1.3)
    const blockH = lines.length * lineH
    const valign = style?.valign ?? 'bottom'
    let ty = valign === 'top' ? it.y + 3 : valign === 'middle' ? it.y + (it.h - blockH) / 2 : it.y + it.h - blockH - 3
    if (blockH > it.h) ty = it.y + 2
    // Numbers too wide for their column show a fill of #, never a misleading truncation.
    const show = typeof value === 'number' && textW > it.w - 4 ? ['#'.repeat(Math.max(1, Math.floor((it.w - 4) / ctx.measureText('#').width)))] : lines
    for (const line of show) {
      const w = show === lines && lines.length === 1 ? textW : ctx.measureText(line).width
      const tx = align === 'right' ? it.x + it.w - PAD - w : align === 'center' ? it.x + (it.w - w) / 2 : it.x + PAD
      ctx.fillText(line, tx, ty + lineH / 2)
      if (style?.underline || style?.strike) {
        const ly = Math.round(ty + lineH / 2 + (style.underline ? 7 : 0)) + 0.5
        ctx.strokeStyle = ctx.fillStyle
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(tx, ly)
        ctx.lineTo(tx + w, ly)
        ctx.stroke()
      }
      ty += lineH
    }
    ctx.restore()
  }

  if (f.painters) {
    const view: PaneView = { sheetId, rows: [r1, r2], cols: [c1, c2], rectOf: (r, c) => ({ x: X(c), y: Y(r), w: cols[c + 1]! - cols[c]!, h: rows[r + 1]! - rows[r]! }) }
    for (const paint of f.painters) {
      ctx.save()
      paint(ctx, view)
      ctx.restore()
    }
  }

  // Collaborators' selections.
  for (const p of f.peers) {
    if (p.sheetId !== sheetId) continue
    const b = rect(p.range)
    ctx.strokeStyle = p.user.color
    ctx.lineWidth = 2
    ctx.strokeRect(Math.round(b.x), Math.round(b.y), Math.round(b.w) - 1, Math.round(b.h) - 1)
    ctx.font = '11px ' + theme.font
    const label = p.user.name
    const lw = ctx.measureText(label).width + 8
    const ly = b.y - 16 < py ? b.y + b.h : b.y - 16
    ctx.fillStyle = p.user.color
    ctx.fillRect(Math.round(b.x) - 1, Math.round(ly), lw, 16)
    ctx.fillStyle = textOn(p.user.color)
    ctx.fillText(label, Math.round(b.x) + 3, Math.round(ly) + 8)
  }

  // Own selection.
  const sel = rect(f.selection)
  const single = f.selection.r1 === f.selection.r2 && f.selection.c1 === f.selection.c2
  if (!single) {
    // Tint the range but leave the active cell clear, so it reads as "typing goes here".
    const activeMerge = covered.get(f.active.row * nCols + f.active.col)
    const act = rect(activeMerge ?? { r1: f.active.row, c1: f.active.col, r2: f.active.row, c2: f.active.col })
    ctx.save()
    ctx.beginPath()
    ctx.rect(sel.x, sel.y, sel.w, sel.h)
    ctx.rect(act.x, act.y, act.w, act.h)
    ctx.clip('evenodd')
    ctx.fillStyle = theme.selectionFill
    ctx.fillRect(sel.x, sel.y, sel.w, sel.h)
    ctx.restore()
  }
  const c = f.copied
  // The copied range's dashed outline stands in for the selection border when they are the same range.
  const copiedIsSel = !!c && c.r1 === f.selection.r1 && c.r2 === f.selection.r2 && c.c1 === f.selection.c1 && c.c2 === f.selection.c2
  ctx.strokeStyle = theme.accent
  ctx.lineWidth = 2
  if (!copiedIsSel) ctx.strokeRect(Math.round(sel.x), Math.round(sel.y), Math.round(sel.w) - 1, Math.round(sel.h) - 1)
  else if (!single) {
    const act = rect(covered.get(f.active.row * nCols + f.active.col) ?? { r1: f.active.row, c1: f.active.col, r2: f.active.row, c2: f.active.col })
    ctx.strokeRect(Math.round(act.x), Math.round(act.y), Math.round(act.w) - 1, Math.round(act.h) - 1)
  }
  // Fill handle. Hidden while editing: it peeks out under an editor wider than the cell.
  if (!f.editing) {
    ctx.fillStyle = theme.accent
    ctx.fillRect(Math.round(sel.x + sel.w) - 5, Math.round(sel.y + sel.h) - 5, 7, 7)
    ctx.strokeStyle = theme.bg
    ctx.lineWidth = 1
    ctx.strokeRect(Math.round(sel.x + sel.w) - 5.5, Math.round(sel.y + sel.h) - 5.5, 8, 8)
  }
  if (f.fillPreview) {
    const b = rect(f.fillPreview)
    ctx.strokeStyle = theme.accent
    ctx.setLineDash([4, 3])
    ctx.strokeRect(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5, Math.round(b.w) - 2, Math.round(b.h) - 2)
    ctx.setLineDash([])
  }
  if (f.copied) {
    const b = rect(f.copied)
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 2
    ctx.setLineDash([6, 4])
    ctx.strokeRect(Math.round(b.x), Math.round(b.y), Math.round(b.w) - 1, Math.round(b.h) - 1)
    ctx.setLineDash([])
  }
  ctx.restore()
  }

  pane(f.scrollX, f.scrollY, headerW + fw, HEADER_H + fh, width - headerW - fw, height - HEADER_H - fh, mainR1, mainR2, mainC1, mainC2)
  if (fr > 0) pane(f.scrollX, 0, headerW + fw, HEADER_H, width - headerW - fw, fh, 0, fr - 1, mainC1, mainC2)
  if (fc > 0) pane(0, f.scrollY, headerW, HEADER_H + fh, fw, height - HEADER_H - fh, mainR1, mainR2, 0, fc - 1)
  if (fr > 0 && fc > 0) pane(0, 0, headerW, HEADER_H, fw, fh, 0, fr - 1, 0, fc - 1)

  // Headers, painted last so cells scroll underneath them.
  ctx.font = '12px ' + theme.font
  ctx.textBaseline = 'middle'
  ctx.fillStyle = theme.headerBg
  ctx.fillRect(0, 0, width, HEADER_H)
  ctx.fillRect(0, 0, headerW, height)
  const s = f.selection
  ctx.lineWidth = 1
  const colHeader = (sx: number, from: number, to: number, clipX: number, clipW: number) => {
    if (clipW <= 0 || to < from) return
    ctx.save()
    ctx.beginPath()
    ctx.rect(clipX, 0, clipW, HEADER_H)
    ctx.clip()
    ctx.strokeStyle = theme.headerBorder
    ctx.beginPath()
    for (let c = from; c <= to; c++) {
      const x = headerW + cols[c]! - sx
      const w = cols[c + 1]! - cols[c]!
      if (w <= 0) {
        // A hidden column: mark the seam so it can be found again.
        ctx.fillStyle = theme.accent
        ctx.fillRect(Math.round(x) - 2, 0, 3, HEADER_H)
        continue
      }
      const selected = c >= s.c1 && c <= s.c2
      if (selected) {
        ctx.fillStyle = theme.headerActiveBg
        ctx.fillRect(x, 0, w, HEADER_H)
      }
      const label = colToLetters(c)
      ctx.fillStyle = selected ? theme.accent : theme.headerText
      ctx.fillText(label, x + (w - ctx.measureText(label).width) / 2, HEADER_H / 2 + 1)
      ctx.moveTo(Math.round(x + w) - 0.5, 0)
      ctx.lineTo(Math.round(x + w) - 0.5, HEADER_H)
    }
    ctx.stroke()
    ctx.restore()
  }
  const rowHeader = (sy: number, from: number, to: number, clipY: number, clipH: number) => {
    if (clipH <= 0 || to < from) return
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, clipY, headerW, clipH)
    ctx.clip()
    ctx.strokeStyle = theme.headerBorder
    ctx.beginPath()
    for (let r = from; r <= to; r++) {
      const y = HEADER_H + rows[r]! - sy
      const h = rows[r + 1]! - rows[r]!
      if (h <= 0) {
        ctx.fillStyle = theme.accent
        ctx.fillRect(0, Math.round(y) - 2, headerW, 3)
        continue
      }
      const selected = r >= s.r1 && r <= s.r2
      if (selected) {
        ctx.fillStyle = theme.headerActiveBg
        ctx.fillRect(0, y, headerW, h)
      }
      const label = String(r + 1)
      ctx.fillStyle = selected ? theme.accent : theme.headerText
      ctx.fillText(label, (headerW - ctx.measureText(label).width) / 2, y + h / 2 + 1)
      ctx.moveTo(0, Math.round(y + h) - 0.5)
      ctx.lineTo(headerW, Math.round(y + h) - 0.5)
    }
    ctx.stroke()
    ctx.restore()
  }
  colHeader(f.scrollX, mainC1, mainC2, headerW + fw, width - headerW - fw)
  colHeader(0, 0, fc - 1, headerW, fw)
  rowHeader(f.scrollY, mainR1, mainR2, HEADER_H + fh, height - HEADER_H - fh)
  rowHeader(0, 0, fr - 1, HEADER_H, fh)

  ctx.strokeStyle = theme.headerBorder
  ctx.beginPath()
  ctx.moveTo(0, HEADER_H - 0.5)
  ctx.lineTo(width, HEADER_H - 0.5)
  ctx.moveTo(headerW - 0.5, 0)
  ctx.lineTo(headerW - 0.5, height)
  ctx.stroke()
  // The freeze boundary gets a firmer line so it reads as a divider.
  if (fr > 0 || fc > 0) {
    ctx.strokeStyle = theme.headerText
    ctx.beginPath()
    if (fr > 0) {
      ctx.moveTo(0, HEADER_H + fh - 0.5)
      ctx.lineTo(width, HEADER_H + fh - 0.5)
    }
    if (fc > 0) {
      ctx.moveTo(headerW + fw - 0.5, 0)
      ctx.lineTo(headerW + fw - 0.5, height)
    }
    ctx.stroke()
  }
  ctx.fillStyle = theme.headerBg
  ctx.fillRect(0, 0, headerW - 1, HEADER_H - 1)
}
