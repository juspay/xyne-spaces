import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import type { CellSnapshot, SheetSnapshot, WorkbookSnapshot } from '@xyne-sheets/core'
import { readXlsx, XlsxError } from '../src'

const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))

/** A workbook laid out the way no library writes it: every part lives at a path only the rels reveal. */
const FIXTURE: Record<string, string> = {
  '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Type="${REL}/officeDocument" Target="/book/wb.xml"/></Relationships>`,
  'book/_rels/wb.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId7" Type="${REL}/worksheet" Target="tabs/first.xml"/>
    <Relationship Id="rId8" Type="${REL}/chartsheet" Target="tabs/chart.xml"/>
    <Relationship Id="rId9" Type="${REL}/worksheet" Target="../other/second.xml"/>
    <Relationship Id="rId2" Type="${REL}/styles" Target="look.xml"/>
    <Relationship Id="rId3" Type="${REL}/sharedStrings" Target="strings.xml"/>
    <Relationship Id="rId4" Type="${REL}/theme" Target="theme/t.xml"/></Relationships>`,
  'book/wb.xml': `<?xml version="1.0"?><workbook ${MAIN}>
    <workbookPr date1904="1"/>
    <sheets>
      <sheet name="Data &amp; More" sheetId="5" r:id="rId7"/>
      <sheet name="Chart" sheetId="6" r:id="rId8"/>
      <sheet name="Second" sheetId="9" r:id="rId9"/>
    </sheets>
    <definedNames>
      <definedName name="Rate">'Data &amp; More'!$B$1</definedName>
      <definedName name="Local" localSheetId="2">Second!$A$1</definedName>
      <definedName name="OnChart" localSheetId="1">Chart!$A$1</definedName>
      <definedName name="_xlnm.Print_Area" localSheetId="0">'Data &amp; More'!$A$1:$C$3</definedName>
      <definedName name="Secret" hidden="1">Second!$A$2</definedName>
    </definedNames></workbook>`,
  'book/strings.xml': `<sst ${MAIN}>
    <si><t>plain</t></si>
    <si><r><rPr><b/></rPr><t xml:space="preserve">rich </t></r><r><t>text</t></r><rPh sb="0" eb="1"><t>IGNORED</t></rPh></si>
    <si><t xml:space="preserve">  padded  </t></si>
    <si><t>a_x000D__x000A_b</t></si>
  </sst>`,
  'book/theme/t.xml': `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x">
    <a:dk1><a:sysClr val="windowText" lastClr="111111"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FEFEFE"/></a:lt1>
    <a:dk2><a:srgbClr val="222222"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>
    <a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
    </a:clrScheme></a:themeElements></a:theme>`,
  'book/look.xml': `<styleSheet ${MAIN}>
    <numFmts count="1"><numFmt numFmtId="164" formatCode="0.0&quot; kg&quot;"/></numFmts>
    <fonts>
      <font><sz val="11"/><color theme="1"/><name val="Calibri"/></font>
      <font><b/><i val="0"/><u/><sz val="14"/><color rgb="FFFF0000"/><name val="Arial"/></font>
      <font><strike/><sz val="11"/><color theme="4"/><name val="Calibri"/></font>
    </fonts>
    <fills>
      <fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor theme="0" tint="-0.5"/><bgColor indexed="64"/></patternFill></fill>
      <fill><patternFill patternType="solid"><fgColor indexed="10"/></patternFill></fill>
    </fills>
    <borders>
      <border><left/><right/><top/><bottom/><diagonal/></border>
      <border><left style="thin"><color auto="1"/></left><right/><top style="mediumDashed"><color rgb="FF00FF00"/></top><bottom style="double"/><diagonal/></border>
    </borders>
    <cellStyleXfs><xf numFmtId="0" fontId="1" fillId="3" borderId="1"/></cellStyleXfs>
    <cellXfs>
      <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
      <xf numFmtId="14" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>
      <xf numFmtId="164" fontId="1" fillId="2" borderId="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
      <xf numFmtId="0" fontId="2" fillId="3" borderId="0"/>
      <xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment horizontal="general"/></xf>
    </cellXfs>
    <dxfs><dxf><font><b/></font><fill><patternFill><bgColor rgb="FFFF0000"/></patternFill></fill></dxf></dxfs>
  </styleSheet>`,
  'book/tabs/first.xml': `<?xml version="1.0" encoding="UTF-8"?><x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <x:dimension ref="A1:XFD1048576"/>
    <x:sheetViews><x:sheetView workbookViewId="0"><x:pane xSplit="1" ySplit="2" topLeftCell="B3" state="frozen"/></x:sheetView></x:sheetViews>
    <x:cols><x:col min="2" max="3" width="20" customWidth="1"/><x:col min="4" max="16384" width="9" hidden="1"/></x:cols>
    <x:sheetData>
      <x:row r="1" ht="30" customHeight="1">
        <x:c r="A1" t="s"><x:v>0</x:v></x:c>
        <x:c r="B1" s="2"><x:v>2.5</x:v></x:c>
        <x:c r="C1" t="s"><x:v>1</x:v></x:c>
        <x:c r="D1" t="s"><x:v>2</x:v></x:c>
        <x:c r="E1" t="s"><x:v>3</x:v></x:c>
      </x:row>
      <x:row r="2">
        <x:c r="A2" t="inlineStr"><x:is><x:r><x:t>in</x:t></x:r><x:r><x:t>line</x:t></x:r></x:is></x:c>
        <x:c r="B2" t="b"><x:v>1</x:v></x:c>
        <x:c r="C2" t="e"><x:v>#DIV/0!</x:v></x:c>
        <x:c r="D2" t="e"><x:v>#GETTING_DATA</x:v></x:c>
        <x:c r="E2" s="1"><x:v>43831</x:v></x:c>
        <x:c r="F2" t="d"><x:v>1904-01-02T12:00:00Z</x:v></x:c>
        <x:c r="G2" s="4"/>
      </x:row>
      <x:row r="3" hidden="1">
        <x:c r="A3"><x:v>1</x:v></x:c>
        <x:c r="B3"><x:f t="shared" ref="B3:B5" si="0">A3*$B$1+B2</x:f><x:v>3.5</x:v></x:c>
        <x:c r="C3" t="str"><x:f>=A2&amp;"&lt;x&gt;"</x:f><x:v>inline&lt;x&gt;</x:v></x:c>
        <x:c r="D3"><x:f t="array" ref="D3:D4">_xlfn.XLOOKUP(1,A3:A5,B3:B5)</x:f><x:v>3.5</x:v></x:c>
      </x:row>
      <x:row r="4">
        <x:c r="A4"><x:v>2</x:v></x:c>
        <x:c r="B4"><x:f t="shared" si="0"/><x:v>8.5</x:v></x:c>
        <x:c r="D4"><x:v>8.5</x:v></x:c>
      </x:row>
      <x:row r="5"><x:c r="B5"><x:f t="shared" si="0"></x:f></x:c><x:c r="C5" s="3"/></x:row>
      <x:row r="2000000"><x:c r="A2000000"><x:v>666</x:v></x:c></x:row>
    </x:sheetData>
    <x:mergeCells count="2"><x:mergeCell ref="A7:C8"/><x:mergeCell ref="E1"/></x:mergeCells>
    <x:futureThing><x:c r="Z99"><x:v>1</x:v></x:c></x:futureThing>
  </x:worksheet>`,
  'book/tabs/chart.xml': '<chartsheet/>',
  'other/second.xml': `<worksheet ${MAIN}><sheetData>
    <row><c><v>1</v></c><c><v>2</v></c></row>
    <row><c t="str"><v>x</v></c></row>
  </sheetData></worksheet>`,
}

const at = (s: SheetSnapshot, row: number, col: number): CellSnapshot | undefined => s.cells.find((c) => c.row === row && c.col === col)
const styleAt = (wb: WorkbookSnapshot, s: SheetSnapshot, row: number, col: number) => wb.styles[at(s, row, col)?.style ?? -1]

describe('readXlsx on a hand-assembled workbook', () => {
  const wb = readXlsx(zip(FIXTURE))
  const [first, second] = wb.sheets as [SheetSnapshot, SheetSnapshot]

  it('follows relationships, keeps sheet order and skips chart sheets', () => {
    expect(wb.sheets.map((s) => s.name)).toEqual(['Data & More', 'Second'])
    expect(wb.date1904).toBe(true)
  })
  it('reads defined names with scope', () => {
    expect(wb.definedNames).toEqual([
      { name: 'Rate', formula: "'Data & More'!$B$1" },
      { name: 'Local', formula: 'Second!$A$1', scope: 'Second' },
    ])
  })
  it('reads shared, rich, padded and escaped strings', () => {
    expect(at(first, 0, 0)?.value).toBe('plain')
    expect(at(first, 0, 2)?.value).toBe('rich text')
    expect(at(first, 0, 3)?.value).toBe('  padded  ')
    expect(at(first, 0, 4)?.value).toBe('a\r\nb')
    expect(at(first, 1, 0)?.value).toBe('inline')
  })
  it('reads booleans, errors and ISO dates', () => {
    expect(at(first, 1, 1)?.value).toBe(true)
    expect(at(first, 1, 2)?.value).toEqual({ error: '#DIV/0!' })
    expect(at(first, 1, 3)?.value).toEqual({ error: '#ERROR!' })
    expect(at(first, 1, 5)?.value).toBe(1.5) // 1904 system
  })
  it('expands shared formulas and keeps cached values', () => {
    expect(at(first, 2, 1)).toMatchObject({ formula: 'A3*$B$1+B2', value: 3.5 })
    expect(at(first, 3, 1)).toMatchObject({ formula: 'A4*$B$1+B3', value: 8.5 })
    expect(at(first, 4, 1)?.formula).toBe('A5*$B$1+B4')
    expect(at(first, 4, 1)?.value).toBeUndefined()
    expect(at(first, 2, 2)).toMatchObject({ formula: 'A2&"<x>"', value: 'inline<x>' })
  })
  it('keeps an array formula on its master cell only', () => {
    expect(at(first, 2, 3)?.formula).toBe('_xlfn.XLOOKUP(1,A3:A5,B3:B5)')
    expect(at(first, 3, 3)).toEqual({ row: 3, col: 3, value: 8.5 })
  })
  it('resolves styles: number formats, fonts, theme/indexed/rgb colours, borders, alignment', () => {
    expect(styleAt(wb, first, 1, 4)).toEqual({ numFmt: 'm/d/yyyy' })
    expect(styleAt(wb, first, 0, 1)).toEqual({
      numFmt: '0.0" kg"',
      bold: true,
      underline: true,
      fontSize: 14,
      fontFamily: 'Arial',
      color: '#FF0000',
      fill: '#7F7F7F', // theme 0 is lt1 (FEFEFE) darkened by half
      align: 'center',
      valign: 'middle',
      wrap: true,
      borderLeft: { style: 'thin' },
      borderTop: { style: 'dashed', color: '#00FF00' },
      borderBottom: { style: 'double' },
    })
    expect(styleAt(wb, first, 4, 2)).toEqual({ strike: true, color: '#4472C4', fill: '#FF0000' })
    expect(at(first, 1, 6)).toBeUndefined() // an xf that changes nothing is not a style
    expect(at(first, 1, 0)?.style).toBeUndefined()
  })
  it('reads sheet geometry without inflating the grid', () => {
    expect(first.frozenRows).toBe(2)
    expect(first.frozenCols).toBe(1)
    expect(first.merges).toEqual([{ r1: 6, c1: 0, r2: 7, c2: 2 }])
    expect(first.colWidths?.[1]).toBe(145)
    expect(first.colWidths?.[2]).toBe(145)
    expect(first.rowHeights).toEqual({ 0: 40 })
    expect(first.hiddenRows).toEqual([2])
    expect(first.rowCount).toBe(100)
    expect(first.colCount).toBe(26)
    expect(first.hiddenCols).toEqual(Array.from({ length: 23 }, (_, i) => i + 3))
    expect(first.cells.every((c) => c.row < 100 && c.col < 26)).toBe(true)
  })
  it('positions cells that have no r attribute', () => {
    expect(second.cells).toEqual([
      { row: 0, col: 0, value: 1 },
      { row: 0, col: 1, value: 2 },
      { row: 1, col: 0, value: 'x' },
    ])
  })
})

describe('readXlsx failure modes', () => {
  it('rejects non-zip input', () => {
    expect(() => readXlsx(strToU8('not a zip at all'))).toThrow(XlsxError)
    expect(() => readXlsx(new Uint8Array(0))).toThrow(XlsxError)
  })
  it('rejects a zip without a workbook', () => {
    expect(() => readXlsx(zip({ 'hello.txt': 'hi' }))).toThrow(/no workbook/)
  })
  it('falls back to conventional paths when rels are missing', () => {
    const wb = readXlsx(
      zip({
        'xl/workbook.xml': `<workbook ${MAIN}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
        'xl/worksheets/sheet1.xml': `<worksheet ${MAIN}><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`,
      }),
    )
    expect(wb).toEqual({ sheets: [{ name: 'S', rowCount: 100, colCount: 26, cells: [{ row: 0, col: 0, value: 7 }] }], styles: [] })
  })
})
