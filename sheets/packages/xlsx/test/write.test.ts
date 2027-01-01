import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import type { CellSnapshot, SheetSnapshot, WorkbookSnapshot } from '@xyne-sheets/core'
import { readXlsx, writeXlsx } from '../src'
import { addFutureFunctionPrefixes } from '../src/write'

const RICH: WorkbookSnapshot = {
  date1904: true,
  definedNames: [
    { name: 'Rate', formula: "'Q1 & Q2'!$B$1" },
    { name: 'Local', formula: 'Other!$A$1', scope: 'Other' },
  ],
  styles: [
    { bold: true, italic: true, underline: true, strike: true, fontSize: 14, fontFamily: 'Arial', color: '#FF0000' },
    { fill: '#FFEE00', align: 'right', valign: 'top', wrap: true },
    { numFmt: 'yyyy-mm-dd' },
    { numFmt: '0.00%' }, // a builtin id
    { numFmt: '0.0" <kg> & more"' },
    { borderTop: { style: 'thin' }, borderRight: { style: 'medium', color: '#0000FF' }, borderBottom: { style: 'double' }, borderLeft: { style: 'dotted', color: '#00FF00' } },
    { valign: 'middle', align: 'center' },
  ],
  sheets: [
    {
      name: 'Q1 & Q2',
      rowCount: 100,
      colCount: 26,
      frozenRows: 1,
      frozenCols: 2,
      colWidths: { 0: 180, 3: 61 },
      rowHeights: { 0: 40, 9: 33 },
      hiddenRows: [4, 9],
      hiddenCols: [3, 5],
      merges: [{ r1: 5, c1: 0, r2: 6, c2: 3 }],
      cells: [
        { row: 0, col: 0, value: 'Name <b> & "quotes"', style: 0 },
        { row: 0, col: 1, value: 0.125, style: 3 },
        { row: 0, col: 2, value: 45292.5, style: 2 },
        { row: 1, col: 0, value: '  leading and trailing  ' },
        { row: 1, col: 1, value: 'multi\nline\r\ntext', style: 1 },
        { row: 1, col: 2, value: true },
        { row: 1, col: 3, value: false },
        { row: 1, col: 4, value: { error: '#N/A' } },
        { row: 1, col: 5, value: 'literal _x0041_ stays' },
        { row: 2, col: 0, value: -1.5e-7 },
        { row: 2, col: 1, value: 1e21, style: 4 },
        { row: 2, col: 2, value: 'repeat' },
        { row: 2, col: 3, value: 'repeat' },
        { row: 2, col: 4, value: '日本語 😀' },
        { row: 3, col: 0, formula: 'SUM(A3:B3)*Rate', value: 12.5 },
        { row: 3, col: 1, formula: 'A1&" <ok>"', value: 'x <ok>' },
        { row: 3, col: 2, formula: 'B2>1', value: false },
        { row: 3, col: 3, formula: '1/0', value: { error: '#DIV/0!' } },
        { row: 3, col: 4, formula: 'Other!A1+1' },
        { row: 3, col: 5, formula: 'XLOOKUP(1,A1:A3,B1:B3)', value: 2, style: 5 },
        { row: 8, col: 8, style: 6 },
      ],
    },
    { name: 'Other', rowCount: 150, colCount: 30, cells: [{ row: 149, col: 29, value: 1 }] },
    { name: 'Empty', rowCount: 100, colCount: 26, cells: [] },
  ],
}

const byPos = (a: CellSnapshot, b: CellSnapshot) => a.row - b.row || a.col - b.col
/** Style indexes are an encoding detail; compare the resolved styles instead. */
function resolved(wb: WorkbookSnapshot) {
  return {
    ...wb,
    styles: undefined,
    sheets: wb.sheets.map((s) => ({ ...s, cells: [...s.cells].sort(byPos).map((c) => ({ ...c, style: c.style === undefined ? undefined : wb.styles[c.style] })) })),
  }
}

describe('writeXlsx', () => {
  it('round-trips a rich workbook through readXlsx', () => {
    const back = readXlsx(writeXlsx(RICH))
    // The writer stores XLOOKUP with its _xlfn. prefix; the lexer hides that again on parse.
    const expected = structuredClone(RICH)
    expected.sheets[0]!.cells.find((c) => c.formula?.startsWith('XLOOKUP'))!.formula = '_xlfn.XLOOKUP(1,A1:A3,B1:B3)'
    expect(resolved(back)).toEqual(resolved(expected))
  })

  it('is stable: write -> read -> write -> read is a fixed point', () => {
    const once = readXlsx(writeXlsx(RICH))
    expect(readXlsx(writeXlsx(once))).toEqual(once)
  })

  it('emits worksheet children in schema order and the mandatory style entries', () => {
    const files = unzipSync(writeXlsx(RICH))
    expect(Object.keys(files)[0]).toBe('[Content_Types].xml')
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!)
    const order = ['<sheetViews>', '<sheetFormatPr', '<cols>', '<sheetData>', '<mergeCells'].map((t) => sheet.indexOf(t))
    expect(order.every((p) => p > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(sheet).toContain('<pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/>')
    const styles = strFromU8(files['xl/styles.xml']!)
    expect(styles).toContain('<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>')
    expect(styles).toContain('numFmtId="10"') // 0.00% is builtin
    expect(styles).toContain('<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>')
    const strings = strFromU8(files['xl/sharedStrings.xml']!)
    expect(strings.match(/<si>/g)).toHaveLength(6) // "repeat" stored once
  })

  it('sanitises and de-duplicates sheet names', () => {
    const sheet = (name: string): SheetSnapshot => ({ name, rowCount: 100, colCount: 26, cells: [] })
    const wb = readXlsx(writeXlsx({ styles: [], sheets: [sheet('a/b:c*d?[e]\\'), sheet('A_B_C_D__E__'), sheet(''), sheet('x'.repeat(40))] }))
    expect(wb.sheets.map((s) => s.name)).toEqual(['a_b_c_d__e__', 'A_B_C_D__E__ (2)', 'Sheet3', 'x'.repeat(31)])
  })

  it('drops characters XML cannot carry and survives odd values', () => {
    const wb = readXlsx(
      writeXlsx({
        styles: [],
        sheets: [{ name: 'S', rowCount: 100, colCount: 26, cells: [{ row: 0, col: 0, value: 'a\u0000\u0008b' }, { row: 0, col: 1, value: NaN }, { row: 0, col: 2, value: null }, { row: 0, col: 3, value: 3 }] }],
      }),
    )
    expect(wb.sheets[0]!.cells).toEqual([
      { row: 0, col: 0, value: 'ab' },
      { row: 0, col: 3, value: 3 },
    ])
  })

  it('writes an empty workbook that still has one sheet', () => {
    expect(readXlsx(writeXlsx({ sheets: [], styles: [] })).sheets).toHaveLength(1)
  })

  it('prefixes post-2007 functions exactly once', () => {
    expect(addFutureFunctionPrefixes('IFS(A1,1)+ifna(B1,0)+SUM(1)')).toBe('_xlfn.IFS(A1,1)+_xlfn.ifna(B1,0)+SUM(1)')
    expect(addFutureFunctionPrefixes('_xlfn.XLOOKUP(1,A:A,B:B)&"IFS(x)"')).toBe('_xlfn.XLOOKUP(1,A:A,B:B)&"IFS(x)"')
    expect(addFutureFunctionPrefixes('STDEV.S(A:A)')).toBe('_xlfn.STDEV.S(A:A)')
    expect(addFutureFunctionPrefixes('"unterminated')).toBe('"unterminated')
  })
})

// ---------- cross-check against an independent implementation, when one is installed ----------

const dir = mkdtempSync(join(tmpdir(), 'xyne-sheets-xlsx-'))
// Runs in the empty temp directory; the only files it touches are ones this test wrote.
const py = (script: string, ...args: string[]) =>
  execFileSync('python3', ['-c', script, ...args], { encoding: 'utf8', cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
let hasOpenpyxl = false
try {
  py('import openpyxl')
  hasOpenpyxl = true
} catch {
  /* not installed: the interop tests are skipped */
}
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe.skipIf(!hasOpenpyxl)('interoperability with openpyxl', () => {
  it('produces a file openpyxl opens and reads identically', () => {
    const path = join(dir, 'ours.xlsx')
    writeFileSync(path, writeXlsx(RICH))
    const out = JSON.parse(
      py(
        `
import json, sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
ws = wb.worksheets[0]
print(json.dumps({
  "names": wb.sheetnames,
  "a1": ws["A1"].value, "bold": ws["A1"].font.b, "size": ws["A1"].font.sz, "font": ws["A1"].font.name, "color": ws["A1"].font.color.rgb,
  "b1": ws["B1"].value, "b1fmt": ws["B1"].number_format, "c1fmt": ws["C1"].number_format,
  "b2": ws["B2"].value, "fill": ws["B2"].fill.fgColor.rgb, "wrap": ws["B2"].alignment.wrap_text, "halign": ws["B2"].alignment.horizontal,
  "c2": ws["C2"].value, "e2": ws["E2"].value, "a2": ws["A2"].value,
  "a4": ws["A4"].value, "f4": ws["F4"].value, "top": ws["F4"].border.top.style, "right": ws["F4"].border.right.color.rgb,
  "merged": [str(r) for r in ws.merged_cells.ranges], "freeze": ws.freeze_panes,
  "widthA": ws.column_dimensions["A"].width, "hiddenD": ws.column_dimensions["D"].hidden,
  "ht1": ws.row_dimensions[1].height, "hidden5": ws.row_dimensions[5].hidden,
  "epoch1904": wb.epoch.year == 1904,
  "defined": sorted(wb.defined_names.keys()), "local": sorted(wb["Other"].defined_names.keys()),
  "last": wb["Other"]["AD150"].value,
}))`,
        path,
      ),
    )
    expect(out).toEqual({
      names: ['Q1 & Q2', 'Other', 'Empty'],
      a1: 'Name <b> & "quotes"',
      bold: true,
      size: 14,
      font: 'Arial',
      color: 'FFFF0000',
      b1: 0.125,
      b1fmt: '0.00%',
      c1fmt: 'yyyy-mm-dd',
      // A carriage return is stored in the spec's _x000D_ form, which Excel decodes and openpyxl passes through.
      b2: 'multi\nline_x000D_\ntext',
      fill: 'FFFFEE00',
      wrap: true,
      halign: 'right',
      c2: true,
      e2: '#N/A',
      a2: '  leading and trailing  ',
      a4: '=SUM(A3:B3)*Rate',
      f4: '=_xlfn.XLOOKUP(1,A1:A3,B1:B3)',
      top: 'thin',
      right: 'FF0000FF',
      merged: ['A6:D7'],
      freeze: 'C2',
      widthA: 25,
      hiddenD: true,
      ht1: 30,
      hidden5: true,
      epoch1904: true,
      defined: ['Rate'],
      local: ['Local'],
      last: 1,
    })
  })

  it('reads a file openpyxl wrote', () => {
    const path = join(dir, 'theirs.xlsx')
    py(
      `
import sys, datetime, openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Data"
ws.append(["name", "qty", "when", "ok"])
ws.append(["widget", 3, datetime.date(2024, 1, 1), True])
ws.append(["gadget", 4.5, datetime.datetime(2024, 1, 2, 6, 0), False])
ws["E2"] = "=B2*2"
ws["E3"] = "=SUM(B2:B3)"
ws["A1"].font = Font(bold=True, color="FF0000")
ws["B2"].fill = PatternFill("solid", fgColor="00FF00")
ws["B2"].number_format = "#,##0.00"
ws["A2"].alignment = Alignment(horizontal="center", wrap_text=True)
ws["A3"].border = Border(bottom=Side(style="thick", color="0000FF"))
ws.merge_cells("A5:B6")
ws.freeze_panes = "A2"
ws.column_dimensions["A"].width = 30
ws.row_dimensions[1].height = 24
wb.create_sheet("Second")["B2"] = "x"
wb.save(sys.argv[1])`,
      path,
    )
    const wb = readXlsx(new Uint8Array(readFileSync(path)))
    expect(wb.sheets.map((s) => s.name)).toEqual(['Data', 'Second'])
    const s = wb.sheets[0]!
    const cell = (row: number, col: number) => s.cells.find((c) => c.row === row && c.col === col)
    const style = (row: number, col: number) => wb.styles[cell(row, col)?.style ?? -1]
    expect(cell(0, 0)?.value).toBe('name')
    expect(style(0, 0)).toEqual({ bold: true, color: '#FF0000' })
    expect(cell(1, 1)?.value).toBe(3)
    expect(style(1, 1)).toEqual({ fill: '#00FF00', numFmt: '#,##0.00' })
    expect(cell(1, 2)?.value).toBe(45292)
    expect(style(1, 2)?.numFmt).toBe('yyyy-mm-dd')
    expect(cell(2, 2)?.value).toBe(45293.25)
    expect(cell(1, 3)?.value).toBe(true)
    expect(cell(1, 4)?.formula).toBe('B2*2')
    expect(cell(2, 4)?.formula).toBe('SUM(B2:B3)')
    expect(style(1, 0)).toEqual({ align: 'center', wrap: true })
    expect(style(2, 0)).toEqual({ borderBottom: { style: 'thick', color: '#0000FF' } })
    expect(s.merges).toEqual([{ r1: 4, c1: 0, r2: 5, c2: 1 }])
    expect(s.frozenRows).toBe(1)
    expect(s.frozenCols).toBeUndefined()
    expect(s.colWidths).toEqual({ 0: 215 })
    expect(s.rowHeights).toEqual({ 0: 32 })
    expect(wb.sheets[1]!.cells).toEqual([{ row: 1, col: 1, value: 'x' }])
  })
})
