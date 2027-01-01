import { describe, expect, it } from 'vitest'
import type { WorkbookSnapshot } from '@xyne-sheets/core'
import { readCsv, writeCsv } from '../src'

const values = (wb: WorkbookSnapshot) => {
  const grid: unknown[][] = []
  for (const c of wb.sheets[0]!.cells) (grid[c.row] ??= [])[c.col] = c.formula !== undefined ? '=' + c.formula : c.value
  return grid
}

describe('readCsv', () => {
  it('handles quotes, embedded delimiters and newlines', () => {
    const wb = readCsv('name,note\r\n"Smith, J","said ""hi""\nand left"\r\nlast,\r\n')
    expect(values(wb)).toEqual([['name', 'note'], ['Smith, J', 'said "hi"\nand left'], ['last']])
    expect(wb.sheets[0]).toMatchObject({ name: 'Sheet1', rowCount: 100, colCount: 26 })
  })
  it('types fields and collects implied number formats', () => {
    const wb = readCsv('1,2.5,TRUE,12%,2024-01-01,=A1+1,\'007,"3"\n', 'Data')
    expect(values(wb)).toEqual([[1, 2.5, true, 0.12, 45292, '=A1+1', "'007", 3]])
    expect(wb.styles).toEqual([{ numFmt: '0%' }, { numFmt: 'yyyy-mm-dd' }])
    expect(wb.sheets[0]!.cells[3]!.style).toBe(0)
    expect(wb.sheets[0]!.cells[4]!.style).toBe(1)
    expect(wb.sheets[0]!.name).toBe('Data')
  })
  it('detects semicolon and tab delimiters and strips a BOM', () => {
    expect(values(readCsv('﻿a;b;c\n1;2;3'))).toEqual([['a', 'b', 'c'], [1, 2, 3]])
    expect(values(readCsv('a\tb\n"x\ty"\t2'))).toEqual([['a', 'b'], ['x\ty', 2]])
  })
  it('keeps sparse positions and bare-CR line endings', () => {
    expect(values(readCsv('a,,c\r,,\rz'))).toEqual([['a', undefined, 'c'], undefined, ['z']])
    expect(readCsv('').sheets[0]!.cells).toEqual([])
  })
})

describe('writeCsv', () => {
  it('round-trips through readCsv', () => {
    const src = 'name,qty,when,note\r\n"Smith, J",3,2024-01-01,"said ""hi""\nbye"\r\n,,,\r\n  padded  ,-1.5,,TRUE'
    const wb = readCsv(src)
    const out = writeCsv(wb.sheets[0]!, wb)
    expect(out).toBe('name,qty,when,note\r\n"Smith, J",3,2024-01-01,"said ""hi""\nbye"\r\n\r\n"  padded  ",-1.5,,TRUE')
    expect(values(readCsv(out))).toEqual(values(wb))
  })
  it('exports cached formula results, errors and raw numbers', () => {
    const wb: WorkbookSnapshot = {
      styles: [{ numFmt: '#,##0.00' }],
      sheets: [{ name: 'S', rowCount: 100, colCount: 26, cells: [
        { row: 0, col: 0, formula: 'B1*2', value: 2469.134 },
        { row: 0, col: 1, value: 1234.567, style: 0 },
        { row: 0, col: 2, value: { error: '#N/A' } },
        { row: 0, col: 3, formula: 'NOW()' },
      ] }],
    }
    expect(writeCsv(wb.sheets[0]!, wb)).toBe('2469.134,1234.567,#N/A')
  })
})
