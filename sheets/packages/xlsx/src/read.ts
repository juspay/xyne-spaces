import {
  ERROR_CODES,
  MAX_COLS,
  MAX_ROWS,
  normRange,
  partsToSerial,
  shiftFormula,
  type CellSnapshot,
  type CellStyle,
  type DefinedName,
  type ErrorCode,
  type RangePos,
  type Scalar,
  type SheetSnapshot,
  type WorkbookSnapshot,
} from '@xyne-sheets/core'
import { strFromU8, unzipSync } from 'fflate'
import { parseStyles, parseTheme } from './styles'
import { decodeOoxmlEscapes, parseXml, xmlBool, type Attrs } from './xml'

export class XlsxError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XlsxError'
  }
}

/** Refuse archives that inflate beyond this; a spreadsheet has no business being larger. */
const MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024
const MIN_ROWS = 100
const MIN_COLS = 26

interface Rel {
  type: string
  target: string
  external: boolean
}

/** Resolve a relationship target against the part that owns the .rels file. */
function resolvePath(basePart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = basePart.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.' && seg !== '') parts.push(seg)
  }
  return parts.join('/')
}

function relsPathFor(part: string): string {
  const i = part.lastIndexOf('/')
  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`
}

/** Attribute lookup that ignores the namespace prefix (r:id, relationships:id, ...). */
function attrLocal(a: Attrs, local: string): string | undefined {
  for (const k in a) if (k === local || k.endsWith(':' + local)) return a[k]
  return undefined
}

/** Parse "BC12" without regex; this runs once per cell. Returns null if malformed or off-grid. */
function parseCellRef(ref: string): { row: number; col: number } | null {
  let i = 0
  let col = 0
  for (; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & ~32
    if (c < 65 || c > 90) break
    col = col * 26 + (c - 64)
  }
  if (i === 0 || i === ref.length) return null
  let row = 0
  for (; i < ref.length; i++) {
    const d = ref.charCodeAt(i) - 48
    if (d < 0 || d > 9) return null
    row = row * 10 + d
  }
  if (row < 1 || row > MAX_ROWS || col > MAX_COLS) return null
  return { row: row - 1, col: col - 1 }
}

function parseRangeRef(ref: string): RangePos | null {
  const [a, b] = ref.replace(/\$/g, '').split(':')
  const p = a ? parseCellRef(a) : null
  const q = b ? parseCellRef(b) : p
  return p && q ? normRange(p.row, p.col, q.row, q.col) : null
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?/
const TIME_ONLY_RE = /^T?(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?/

function isoToSerial(text: string, date1904: boolean): number | undefined {
  let m = ISO_RE.exec(text)
  if (m) return partsToSerial(+m[1]!, +m[2]!, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), date1904)
  m = TIME_ONLY_RE.exec(text)
  if (m) return (+m[1]! * 3600 + +m[2]! * 60 + +(m[3] ?? 0)) / 86400
  return undefined
}

function toError(code: string): Scalar {
  const upper = code.toUpperCase() as ErrorCode
  return { error: ERROR_CODES.includes(upper) ? upper : '#ERROR!' }
}

/** Text of a string item: plain <t>, or rich-text runs joined; phonetic (rPh) runs are skipped. */
class TextCollector {
  private buf = ''
  private inT = false
  private preserve = false
  private piece = ''
  private phonetic = 0
  reset(): void {
    this.buf = ''
    this.inT = false
    this.phonetic = 0
  }
  open(name: string, a: Attrs): void {
    if (name === 'rPh') this.phonetic++
    else if (name === 't' && this.phonetic === 0) {
      this.inT = true
      this.piece = ''
      this.preserve = a['xml:space'] === 'preserve'
    }
  }
  text(t: string): void {
    if (this.inT) this.piece += t
  }
  close(name: string): void {
    if (name === 'rPh') this.phonetic--
    else if (name === 't' && this.inT) {
      this.inT = false
      this.buf += this.preserve ? this.piece : this.piece.trim()
    }
  }
  value(): string {
    return decodeOoxmlEscapes(this.buf)
  }
}

function parseSharedStrings(xml: string | undefined): string[] {
  const out: string[] = []
  if (!xml) return out
  const tc = new TextCollector()
  parseXml(xml, {
    open(name, a) {
      if (name === 'si') tc.reset()
      else tc.open(name, a)
    },
    text: (t) => tc.text(t),
    close(name) {
      if (name === 'si') out.push(tc.value())
      else tc.close(name)
    },
  })
  return out
}

interface StyleInterner {
  /** Map a cellXfs index to an index in the snapshot's style table, or undefined for "no style". */
  (xf: number): number | undefined
}

function parseSheet(xml: string, name: string, shared: string[], styleOf: StyleInterner, date1904: boolean): SheetSnapshot {
  const cells: CellSnapshot[] = []
  const colWidths = new Map<number, number>()
  const rowHeights = new Map<number, number>()
  const hiddenRows: number[] = []
  const hiddenCols: number[] = []
  const merges: RangePos[] = []
  const sharedFormulas = new Map<string, { formula: string; row: number; col: number }>()
  let frozenRows = 0
  let frozenCols = 0
  let maxRow = -1
  let maxCol = -1

  // Running position, for producers that omit the r attribute.
  let curRow = -1
  let curCol = -1
  let inSheetData = false
  let cell: { row: number; col: number; t: string; s: number } | null = null
  let capture: 'v' | 'f' | null = null
  let vText = ''
  let fText = ''
  let hasV = false
  let fAttrs: Attrs | null = null
  let inIs = false
  const tc = new TextCollector()

  const finishCell = () => {
    const c = cell!
    let value: Scalar | undefined
    if (c.t === 'inlineStr') value = tc.value()
    else if (hasV) {
      switch (c.t) {
        case 's':
          value = shared[parseInt(vText, 10)] ?? ''
          break
        case 'str':
          value = decodeOoxmlEscapes(vText)
          break
        case 'b':
          value = vText.trim() === '1' || vText.trim().toLowerCase() === 'true'
          break
        case 'e':
          value = toError(vText.trim())
          break
        case 'd':
          value = isoToSerial(vText.trim(), date1904)
          break
        default: {
          const n = parseFloat(vText)
          if (!isNaN(n)) value = n
        }
      }
    }

    let formula: string | undefined
    if (fAttrs) {
      const text = fText.startsWith('=') ? fText.slice(1) : fText
      const si = fAttrs.si
      if (fAttrs.t === 'shared' && si !== undefined) {
        if (text !== '') {
          sharedFormulas.set(si, { formula: text, row: c.row, col: c.col })
          formula = text
        } else {
          const master = sharedFormulas.get(si)
          if (master) formula = shiftFormula(master.formula, c.row - master.row, c.col - master.col)
        }
      } else if (text !== '') formula = text
    }

    const style = styleOf(c.s)
    if (formula === undefined && style === undefined && (value === undefined || value === '')) return
    const snap: CellSnapshot = { row: c.row, col: c.col }
    if (value !== undefined && !(value === '' && formula === undefined)) snap.value = value
    if (formula !== undefined) snap.formula = formula
    if (style !== undefined) snap.style = style
    cells.push(snap)
    if (c.row > maxRow) maxRow = c.row
    if (c.col > maxCol) maxCol = c.col
  }

  parseXml(xml, {
    open(tag, a) {
      if (cell) {
        if (tag === 'v') {
          capture = 'v'
          vText = ''
          hasV = true
        } else if (tag === 'f') {
          capture = 'f'
          fText = ''
          fAttrs = a
        } else if (tag === 'is') {
          inIs = true
          tc.reset()
        } else if (inIs) tc.open(tag, a)
        return
      }
      switch (tag) {
        case 'sheetData':
          inSheetData = true
          break
        case 'row': {
          if (!inSheetData) break
          const r = a.r === undefined ? curRow + 1 : parseInt(a.r, 10) - 1
          curRow = r >= 0 && r < MAX_ROWS ? r : -2 // -2 marks a row to skip entirely
          curCol = -1
          if (curRow < 0) break
          if (a.ht !== undefined && xmlBool(a.customHeight)) rowHeights.set(curRow, Math.round((parseFloat(a.ht) * 4) / 3))
          if (xmlBool(a.hidden)) hiddenRows.push(curRow)
          break
        }
        case 'c': {
          if (!inSheetData || curRow < 0) break
          let row = curRow
          let col = curCol + 1
          if (a.r !== undefined) {
            const p = parseCellRef(a.r)
            if (!p) break
            row = p.row
            col = p.col
          }
          if (col >= MAX_COLS) break
          curCol = col
          cell = { row, col, t: a.t ?? 'n', s: a.s === undefined ? 0 : parseInt(a.s, 10) }
          hasV = false
          fAttrs = null
          vText = fText = ''
          tc.reset()
          break
        }
        case 'col': {
          const min = parseInt(a.min ?? '', 10)
          const max = Math.min(parseInt(a.max ?? '', 10), MAX_COLS)
          if (!(min >= 1) || !(max >= min)) break
          const width = a.width === undefined ? NaN : parseFloat(a.width)
          const hidden = xmlBool(a.hidden)
          for (let c = min - 1; c < max; c++) {
            if (!isNaN(width) && width > 0) colWidths.set(c, Math.round(width * 7 + 5))
            if (hidden) hiddenCols.push(c)
          }
          break
        }
        case 'pane':
          if (a.state === 'frozen' || a.state === 'frozenSplit') {
            frozenCols = Math.max(0, Math.round(parseFloat(a.xSplit ?? '0')) || 0)
            frozenRows = Math.max(0, Math.round(parseFloat(a.ySplit ?? '0')) || 0)
          }
          break
        case 'mergeCell': {
          const r = a.ref ? parseRangeRef(a.ref) : null
          if (r && (r.r1 !== r.r2 || r.c1 !== r.c2)) merges.push(r)
          break
        }
        default:
      }
    },
    text(t) {
      if (capture === 'v') vText += t
      else if (capture === 'f') fText += t
      else if (inIs) tc.text(t)
    },
    close(tag) {
      if (!cell) {
        if (tag === 'sheetData') inSheetData = false
        return
      }
      if (tag === 'c') {
        finishCell()
        cell = null
        capture = null
        inIs = false
      } else if (tag === 'v' || tag === 'f') capture = null
      else if (tag === 'is') inIs = false
      else if (inIs) tc.close(tag)
    },
  })

  for (const m of merges) {
    if (m.r2 > maxRow) maxRow = m.r2
    if (m.c2 > maxCol) maxCol = m.c2
  }
  // The grid is sized by what is actually used. Whole-column <col> entries and
  // formatted-to-the-bottom rows must not inflate it to Excel's million rows.
  const rowCount = Math.max(maxRow + 1, MIN_ROWS)
  const colCount = Math.max(maxCol + 1, MIN_COLS)
  const sheet: SheetSnapshot = { name, rowCount, colCount, cells }
  const within = (m: Map<number, number>, limit: number) => {
    const out: Record<number, number> = {}
    let any = false
    for (const [k, v] of m) {
      if (k < limit) {
        out[k] = v
        any = true
      }
    }
    return any ? out : undefined
  }
  const widths = within(colWidths, colCount)
  const heights = within(rowHeights, rowCount)
  if (widths) sheet.colWidths = widths
  if (heights) sheet.rowHeights = heights
  const hr = hiddenRows.filter((r) => r < rowCount)
  const hc = hiddenCols.filter((c) => c < colCount)
  if (hr.length) sheet.hiddenRows = hr
  if (hc.length) sheet.hiddenCols = hc
  if (merges.length) sheet.merges = merges
  if (frozenRows > 0) sheet.frozenRows = Math.min(frozenRows, rowCount)
  if (frozenCols > 0) sheet.frozenCols = Math.min(frozenCols, colCount)
  return sheet
}

/** Parse an .xlsx file into the positional interchange snapshot. Throws XlsxError. */
export function readXlsx(data: Uint8Array): WorkbookSnapshot {
  let files: Record<string, Uint8Array>
  let total = 0
  try {
    files = unzipSync(data, {
      filter(file) {
        total += file.originalSize
        if (total > MAX_UNCOMPRESSED_BYTES) throw new XlsxError('Workbook is too large to open')
        // Media, embedded objects and binaries are never needed.
        return /\.(xml|rels)$/i.test(file.name)
      },
    })
  } catch (e) {
    if (e instanceof XlsxError) throw e
    throw new XlsxError('Not a valid .xlsx file (it is not a zip archive)')
  }
  // Zip entry names are case-sensitive, but producers disagree on case; look up loosely.
  const byLower = new Map<string, string>()
  for (const name of Object.keys(files)) byLower.set(name.toLowerCase(), name)
  const text = (path: string | undefined): string | undefined => {
    if (path === undefined) return undefined
    const real = byLower.get(path.replace(/^\//, '').toLowerCase())
    if (real === undefined) return undefined
    let s = strFromU8(files[real]!)
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
    return s
  }
  const rels = (part: string): Map<string, Rel> => {
    const out = new Map<string, Rel>()
    const xml = text(relsPathFor(part))
    if (xml)
      parseXml(xml, {
        open(name, a) {
          if (name === 'Relationship' && a.Id && a.Target !== undefined) {
            const external = a.TargetMode === 'External'
            out.set(a.Id, { type: a.Type ?? '', external, target: external ? a.Target : resolvePath(part, a.Target) })
          }
        },
      })
    return out
  }
  const ofType = (m: Map<string, Rel>, suffix: string) => [...m.values()].find((r) => !r.external && r.type.endsWith(suffix))?.target

  const workbookPath = ofType(rels(''), '/officeDocument') ?? 'xl/workbook.xml'
  const workbookXml = text(workbookPath)
  if (workbookXml === undefined) throw new XlsxError('Not a valid .xlsx file (no workbook part)')
  const wbRels = rels(workbookPath)

  // --- workbook.xml: sheet order, date system, defined names
  const sheetEntries: { name: string; rid: string | undefined }[] = []
  const rawNames: { name: string; local?: number; hidden: boolean; text: string }[] = []
  let date1904 = false
  let curName: (typeof rawNames)[number] | null = null
  parseXml(workbookXml, {
    open(name, a) {
      if (name === 'workbookPr') date1904 = xmlBool(a.date1904)
      else if (name === 'sheet') sheetEntries.push({ name: a.name ?? `Sheet${sheetEntries.length + 1}`, rid: attrLocal(a, 'id') })
      else if (name === 'definedName' && a.name) {
        curName = { name: a.name, hidden: xmlBool(a.hidden), text: '' }
        if (a.localSheetId !== undefined) curName.local = parseInt(a.localSheetId, 10)
      }
    },
    text(t) {
      if (curName) curName.text += t
    },
    close(name) {
      if (name === 'definedName' && curName) {
        rawNames.push(curName)
        curName = null
      }
    },
  })

  const theme = parseTheme(text(ofType(wbRels, '/theme')))
  const xfStyles = parseStyles(text(ofType(wbRels, '/styles') ?? 'xl/styles.xml'), theme)
  const shared = parseSharedStrings(text(ofType(wbRels, '/sharedStrings') ?? 'xl/sharedStrings.xml'))

  // Many xfs collapse to the same visible style; intern them into one table.
  const styles: CellStyle[] = []
  const styleIds = new Map<string, number>()
  const xfToStyle = new Map<number, number | undefined>()
  const styleOf: StyleInterner = (xf) => {
    if (xfToStyle.has(xf)) return xfToStyle.get(xf)
    const s = xfStyles[xf]
    let id: number | undefined
    if (s && Object.keys(s).length > 0) {
      const k = JSON.stringify(s, Object.keys(s).sort())
      id = styleIds.get(k)
      if (id === undefined) {
        id = styles.length
        styles.push(s)
        styleIds.set(k, id)
      }
    }
    xfToStyle.set(xf, id)
    return id
  }

  const sheets: SheetSnapshot[] = []
  const included: (string | undefined)[] = [] // workbook index -> name, if the sheet was read
  for (const entry of sheetEntries) {
    const rel = entry.rid === undefined ? undefined : wbRels.get(entry.rid)
    // Chart sheets, macro sheets and dialog sheets have their own relationship types.
    const xml = rel && !rel.external && rel.type.endsWith('/worksheet') ? text(rel.target) : undefined
    if (xml === undefined) {
      included.push(undefined)
      continue
    }
    sheets.push(parseSheet(xml, entry.name, shared, styleOf, date1904))
    included.push(entry.name)
  }
  if (sheets.length === 0) throw new XlsxError('The workbook contains no worksheets')

  const definedNames: DefinedName[] = []
  for (const n of rawNames) {
    if (n.hidden || n.name.startsWith('_xlnm.') || n.text.trim() === '') continue
    const def: DefinedName = { name: n.name, formula: n.text.trim().replace(/^=/, '') }
    if (n.local !== undefined) {
      const scope = included[n.local]
      if (scope === undefined) continue
      def.scope = scope
    }
    definedNames.push(def)
  }

  const wb: WorkbookSnapshot = { sheets, styles }
  if (definedNames.length) wb.definedNames = definedNames
  if (date1904) wb.date1904 = true
  return wb
}
