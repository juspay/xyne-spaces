import {
  formatValue,
  isDateFormat,
  isError,
  parseInput,
  type CellSnapshot,
  type CellStyle,
  type SheetSnapshot,
  type WorkbookSnapshot,
} from '@xyne-sheets/core'

/** Pick the delimiter that splits the first record into the most fields. */
function detectDelimiter(text: string): string {
  let best = ','
  let bestCount = 0
  for (const d of [',', ';', '\t']) {
    let count = 0
    let quoted = false
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (ch === '"') quoted = !quoted
      else if (!quoted && (ch === '\n' || ch === '\r')) break
      else if (!quoted && ch === d) count++
    }
    if (count > bestCount) {
      best = d
      bestCount = count
    }
  }
  return best
}

/** RFC 4180 records: quoted fields may contain delimiters, newlines and doubled quotes. */
function parseRecords(text: string, delim: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let i = 0
  const n = text.length
  const endRow = () => {
    row.push(field)
    field = ''
    rows.push(row)
    row = []
  }
  while (i < n) {
    const ch = text[i]!
    if (ch === '"' && field === '') {
      i++
      for (;;) {
        const q = text.indexOf('"', i)
        if (q < 0) {
          field += text.slice(i)
          i = n
          break
        }
        field += text.slice(i, q)
        if (text[q + 1] === '"') {
          field += '"'
          i = q + 2
        } else {
          i = q + 1
          break
        }
      }
      // Anything between the closing quote and the delimiter is kept verbatim.
      while (i < n && text[i] !== delim && text[i] !== '\n' && text[i] !== '\r') field += text[i++]
      continue
    }
    if (ch === delim) {
      row.push(field)
      field = ''
      i++
    } else if (ch === '\n' || ch === '\r') {
      endRow()
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1
    } else {
      field += ch
      i++
    }
  }
  if (field !== '' || row.length > 0) endRow()
  return rows
}

/** Parse delimited text into a one-sheet workbook, typing fields as a person typing them would. */
export function readCsv(text: string, sheetName = 'Sheet1'): WorkbookSnapshot {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const records = parseRecords(text, detectDelimiter(text))
  const cells: CellSnapshot[] = []
  const styles: CellStyle[] = []
  const styleIds = new Map<string, number>()
  let maxCol = -1
  records.forEach((record, row) => {
    record.forEach((field, col) => {
      if (field === '') return
      const cell: CellSnapshot = { row, col }
      // A leading apostrophe is data in a CSV, not the "treat as text" marker it is in the editor.
      const parsed = field.startsWith("'") ? { value: field } : parseInput(field)
      if (parsed.formula !== undefined) cell.formula = parsed.formula
      else cell.value = parsed.value ?? null
      if ('numFmt' in parsed && parsed.numFmt) {
        let id = styleIds.get(parsed.numFmt)
        if (id === undefined) {
          id = styles.length
          styles.push({ numFmt: parsed.numFmt })
          styleIds.set(parsed.numFmt, id)
        }
        cell.style = id
      }
      cells.push(cell)
      if (col > maxCol) maxCol = col
    })
  })
  return {
    sheets: [{ name: sheetName, rowCount: Math.max(records.length, 100), colCount: Math.max(maxCol + 1, 26), cells }],
    styles,
  }
}

/** Serialise one sheet as comma-separated text. Formula cells export their cached value. */
export function writeCsv(sheet: SheetSnapshot, wb: WorkbookSnapshot): string {
  const grid: string[][] = []
  for (const c of sheet.cells) {
    const v = c.value
    if (v === undefined || v === null) continue
    let text: string
    if (typeof v === 'string') text = v
    else if (typeof v === 'boolean') text = v ? 'TRUE' : 'FALSE'
    else if (isError(v)) text = v.error
    else {
      // Dates are meaningless as serial numbers outside a spreadsheet; other formats would lose precision.
      const fmt = c.style === undefined ? undefined : wb.styles[c.style]?.numFmt
      text = isDateFormat(fmt) ? formatValue(v, fmt, { date1904: wb.date1904 ?? false }) : String(v)
    }
    if (/[",\n\r]|^\s|\s$/.test(text)) text = `"${text.replace(/"/g, '""')}"`
    const row = (grid[c.row] ??= [])
    row[c.col] = text
  }
  const lines: string[] = []
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] ?? []
    const out: string[] = []
    for (let c = 0; c < row.length; c++) out.push(row[c] ?? '')
    lines.push(out.join(','))
  }
  return lines.join('\r\n')
}
