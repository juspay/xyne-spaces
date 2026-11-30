import {
  formatA1,
  formatA1Range,
  isError,
  tokenize,
  type CellSnapshot,
  type SheetSnapshot,
  type WorkbookSnapshot,
} from '@xyne-sheets/core'
import { strToU8, zipSync } from 'fflate'
import { buildStyles } from './styles'
import { encodeOoxmlEscapes, escapeXml } from './xml'

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

/**
 * Functions added after Excel 2007 are stored with a "_xlfn." prefix; without
 * it Excel shows #NAME? until the cell is re-entered.
 */
const FUTURE_FUNCTIONS = new Set(['XLOOKUP', 'IFS', 'SWITCH', 'TEXTJOIN', 'CONCAT', 'MAXIFS', 'MINIFS', 'IFNA', 'XOR', 'STDEV.S', 'STDEV.P', 'VAR.S', 'VAR.P', 'DAYS'])

export function addFutureFunctionPrefixes(formula: string): string {
  let tokens
  try {
    tokens = tokenize(formula)
  } catch {
    return formula
  }
  let out = ''
  let last = 0
  for (const t of tokens) {
    if (t.type !== 'func' || !FUTURE_FUNCTIONS.has(t.value)) continue
    if (/^_xlfn\./i.test(formula.slice(t.start, t.end))) continue
    out += formula.slice(last, t.start) + '_xlfn.'
    last = t.start
  }
  return out + formula.slice(last)
}

/** Sheet names: at most 31 characters, none of []:*?/\, not blank, unique ignoring case. */
function sheetNames(sheets: readonly SheetSnapshot[]): string[] {
  const used = new Set<string>()
  return sheets.map((s, i) => {
    const base = s.name.replace(/[[\]:*?/\\]/g, '_').replace(/^'+|'+$/g, '').slice(0, 31).trim() || `Sheet${i + 1}`
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`
      name = base.slice(0, 31 - suffix.length) + suffix
    }
    used.add(name.toLowerCase())
    return name
  })
}

class SharedStrings {
  private ids = new Map<string, number>()
  private list: string[] = []
  private uses = 0
  id(s: string): number {
    this.uses++
    let id = this.ids.get(s)
    if (id === undefined) {
      id = this.list.length
      this.list.push(s)
      this.ids.set(s, id)
    }
    return id
  }
  xml(): string {
    const items = this.list.map((s) => `<si>${textElement(s)}</si>`).join('')
    return `${HEADER}<sst xmlns="${NS_MAIN}" count="${this.uses}" uniqueCount="${this.list.length}">${items}</sst>`
  }
}

function textElement(s: string): string {
  const body = escapeXml(encodeOoxmlEscapes(s))
  return /^\s|\s$|\n/.test(s) ? `<t xml:space="preserve">${body}</t>` : `<t>${body}</t>`
}

function cellXml(c: CellSnapshot, xf: number | undefined, strings: SharedStrings): string {
  const ref = formatA1(c.row, c.col)
  const s = xf ? ` s="${xf}"` : ''
  const v = c.value
  if (c.formula !== undefined) {
    const f = `<f>${escapeXml(addFutureFunctionPrefixes(c.formula))}</f>`
    if (v === undefined || v === null) return `<c r="${ref}"${s}>${f}</c>`
    if (typeof v === 'string') return `<c r="${ref}"${s} t="str">${f}<v>${escapeXml(encodeOoxmlEscapes(v))}</v></c>`
    if (typeof v === 'boolean') return `<c r="${ref}"${s} t="b">${f}<v>${v ? 1 : 0}</v></c>`
    if (isError(v)) return `<c r="${ref}"${s} t="e">${f}<v>${escapeXml(v.error)}</v></c>`
    return isFinite(v) ? `<c r="${ref}"${s}>${f}<v>${v}</v></c>` : `<c r="${ref}"${s}>${f}</c>`
  }
  if (v === undefined || v === null || (typeof v === 'number' && !isFinite(v))) return xf ? `<c r="${ref}"${s}/>` : ''
  if (typeof v === 'string') return `<c r="${ref}"${s} t="s"><v>${strings.id(v)}</v></c>`
  if (typeof v === 'boolean') return `<c r="${ref}"${s} t="b"><v>${v ? 1 : 0}</v></c>`
  if (isError(v)) return `<c r="${ref}"${s} t="e"><v>${escapeXml(v.error)}</v></c>`
  return `<c r="${ref}"${s}><v>${v}</v></c>`
}

function sheetXml(sheet: SheetSnapshot, xfIds: number[], strings: SharedStrings, first: boolean): string {
  // Children of <worksheet> must appear in schema order or Excel offers to "repair" the file.
  let out = `${HEADER}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`

  const fr = sheet.frozenRows ?? 0
  const fc = sheet.frozenCols ?? 0
  out += `<sheetViews><sheetView${first ? ' tabSelected="1"' : ''} workbookViewId="0">`
  if (fr > 0 || fc > 0) {
    const active = fr > 0 && fc > 0 ? 'bottomRight' : fr > 0 ? 'bottomLeft' : 'topRight'
    out +=
      '<pane' +
      (fc > 0 ? ` xSplit="${fc}"` : '') +
      (fr > 0 ? ` ySplit="${fr}"` : '') +
      ` topLeftCell="${formatA1(fr, fc)}" activePane="${active}" state="frozen"/>` +
      `<selection pane="${active}"/>`
  }
  out += '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>'

  const hiddenCols = new Set(sheet.hiddenCols ?? [])
  const colIdx = [...new Set([...Object.keys(sheet.colWidths ?? {}).map(Number), ...hiddenCols])].filter((c) => c >= 0).sort((a, b) => a - b)
  if (colIdx.length) {
    out += '<cols>'
    for (const c of colIdx) {
      const px = sheet.colWidths?.[c]
      out +=
        `<col min="${c + 1}" max="${c + 1}"` +
        (px !== undefined ? ` width="${Math.max(0, (px - 5) / 7)}" customWidth="1"` : '') +
        (hiddenCols.has(c) ? ' hidden="1"' : '') +
        '/>'
    }
    out += '</cols>'
  }

  const rows = new Map<number, CellSnapshot[]>()
  for (const c of sheet.cells) {
    let list = rows.get(c.row)
    if (!list) rows.set(c.row, (list = []))
    list.push(c)
  }
  const hiddenRows = new Set(sheet.hiddenRows ?? [])
  for (const r of Object.keys(sheet.rowHeights ?? {})) if (!rows.has(+r)) rows.set(+r, [])
  for (const r of hiddenRows) if (!rows.has(r)) rows.set(r, [])
  out += '<sheetData>'
  for (const r of [...rows.keys()].sort((a, b) => a - b)) {
    const px = sheet.rowHeights?.[r]
    const cellsXml = rows
      .get(r)!
      .sort((a, b) => a.col - b.col)
      .map((c) => cellXml(c, c.style === undefined ? undefined : xfIds[c.style], strings))
      .join('')
    const attrs = (px !== undefined ? ` ht="${(px * 3) / 4}" customHeight="1"` : '') + (hiddenRows.has(r) ? ' hidden="1"' : '')
    if (cellsXml === '' && attrs === '') continue
    out += `<row r="${r + 1}"${attrs}>${cellsXml}</row>`
  }
  out += '</sheetData>'

  if (sheet.merges?.length) {
    out += `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${formatA1Range(m)}"/>`).join('')}</mergeCells>`
  }
  return out + '</worksheet>'
}

/** Serialise a snapshot to .xlsx bytes. */
export function writeXlsx(wb: WorkbookSnapshot): Uint8Array {
  const sheets = wb.sheets.length ? wb.sheets : [{ name: 'Sheet1', rowCount: 1, colCount: 1, cells: [] }]
  const names = sheetNames(sheets)
  const { xml: stylesXml, xfIds } = buildStyles(wb.styles)
  const strings = new SharedStrings()
  const files: Record<string, Uint8Array> = {}
  const put = (path: string, xml: string) => (files[path] = strToU8(xml))

  sheets.forEach((s, i) => put(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, xfIds, strings, i === 0)))

  const definedNames = (wb.definedNames ?? [])
    .map((n) => {
      let local = ''
      if (n.scope !== undefined) {
        const idx = sheets.findIndex((s) => s.name === n.scope)
        if (idx < 0) return ''
        local = ` localSheetId="${idx}"`
      }
      return `<definedName name="${escapeXml(n.name)}"${local}>${escapeXml(n.formula)}</definedName>`
    })
    .join('')

  put(
    'xl/workbook.xml',
    `${HEADER}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
      `<workbookPr${wb.date1904 ? ' date1904="1"' : ''}/>` +
      '<bookViews><workbookView/></bookViews>' +
      `<sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>` +
      (definedNames ? `<definedNames>${definedNames}</definedNames>` : '') +
      '</workbook>',
  )
  const n = sheets.length
  put(
    'xl/_rels/workbook.xml.rels',
    `${HEADER}<Relationships xmlns="${NS_PKG_REL}">` +
      sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId${n + 2}" Type="${NS_REL}/sharedStrings" Target="sharedStrings.xml"/>` +
      '</Relationships>',
  )
  put('xl/styles.xml', stylesXml)
  put('xl/sharedStrings.xml', strings.xml())
  put(
    '_rels/.rels',
    `${HEADER}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  )
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
  put(
    '[Content_Types].xml',
    `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>` +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ct}.worksheet+xml"/>`).join('') +
      `<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/>` +
      `<Override PartName="/xl/sharedStrings.xml" ContentType="${ct}.sharedStrings+xml"/>` +
      '</Types>',
  )

  // [Content_Types].xml goes first: some consumers sniff the type from the first entry.
  const ordered: Record<string, Uint8Array> = { '[Content_Types].xml': files['[Content_Types].xml']! }
  for (const [k, v] of Object.entries(files)) ordered[k] = v
  return zipSync(ordered, { level: 6 })
}
