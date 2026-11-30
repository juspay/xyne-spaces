import { describe, expect, it } from 'vitest'
import {
  colToLetters,
  formatValue,
  isDateFormat,
  lettersToCol,
  parseA1,
  parseInput,
  partsToSerial,
  serialToParts,
  shiftFormula,
  tokenize,
  valueToInput,
} from '../src'

describe('address', () => {
  it('round-trips column letters', () => {
    for (const c of [0, 25, 26, 51, 701, 702, 16383]) expect(lettersToCol(colToLetters(c))).toBe(c)
    expect(colToLetters(0)).toBe('A')
    expect(colToLetters(26)).toBe('AA')
    expect(colToLetters(16383)).toBe('XFD')
  })
  it('parses A1', () => {
    expect(parseA1('$B$3')).toEqual({ row: 2, col: 1 })
    expect(parseA1('XFE1')).toBeNull()
    expect(parseA1('A0')).toBeNull()
  })
})

describe('lexer', () => {
  const kinds = (f: string) => tokenize(f).filter((t) => t.type !== 'ws').map((t) => t.type)
  it('distinguishes references, functions and names', () => {
    expect(kinds('SUM(A1:B2)+LOG10(100)*rate')).toEqual(['func', 'punct', 'ref', 'punct', 'op', 'func', 'punct', 'number', 'punct', 'op', 'name'])
  })
  it('lexes sheet-qualified and whole-axis references', () => {
    const [a, , b, , c] = tokenize("'My ''Sheet'!$A$1+Data!B:C+2:3")
    expect(a).toMatchObject({ type: 'ref', sheet: "My 'Sheet", a: { row: 0, col: 0, rowAbs: true, colAbs: true } })
    expect(b).toMatchObject({ type: 'ref', sheet: 'Data', a: { row: null, col: 1 }, b: { row: null, col: 2 } })
    expect(c).toMatchObject({ type: 'ref', a: { row: 1, col: null }, b: { row: 2, col: null } })
  })
  it('lexes strings, errors, booleans and numbers', () => {
    expect(tokenize('"a""b"')[0]).toMatchObject({ type: 'string', value: 'a"b' })
    expect(tokenize('#DIV/0!')[0]).toMatchObject({ type: 'error', value: '#DIV/0!' })
    expect(tokenize('true')[0]).toMatchObject({ type: 'bool', value: true })
    expect(tokenize('1.5e3')[0]).toMatchObject({ type: 'number', value: 1500 })
    expect(tokenize('_xlfn.XLOOKUP(1)')[0]).toMatchObject({ type: 'func', value: 'XLOOKUP' })
  })
  it('shifts relative references only', () => {
    expect(shiftFormula('A1+$A1+A$1+$A$1', 1, 1)).toBe('B2+$A2+B$1+$A$1')
    expect(shiftFormula('SUM(A1:B2)&"A1"', 2, 0)).toBe('SUM(A3:B4)&"A1"')
    expect(shiftFormula('A1+B:B', -1, 0)).toBe('#REF!+B:B')
  })
})

describe('dates', () => {
  it('matches Excel serials including the 1900 leap bug', () => {
    expect(partsToSerial(1900, 1, 1)).toBe(1)
    expect(partsToSerial(1900, 3, 1)).toBe(61)
    expect(partsToSerial(2024, 1, 1)).toBe(45292)
    expect(serialToParts(60)).toMatchObject({ year: 1900, month: 2, day: 29 })
    expect(serialToParts(45292.5)).toMatchObject({ year: 2024, month: 1, day: 1, hour: 12, weekday: 1 })
    expect(serialToParts(1)).toMatchObject({ year: 1900, month: 1, day: 1 })
  })
})

describe('number formats', () => {
  it('formats numbers', () => {
    expect(formatValue(1234.5678, '#,##0.00')).toBe('1,234.57')
    expect(formatValue(0.256, '0%')).toBe('26%')
    expect(formatValue(0.256, '0.0%')).toBe('25.6%')
    expect(formatValue(-5, '0.00;(0.00)')).toBe('(5.00)')
    expect(formatValue(-5, '0.00')).toBe('-5.00')
    expect(formatValue(1234567, '#,##0,"K"')).toBe('1,235K')
    expect(formatValue(12345, '0.00E+00')).toBe('1.23E+04')
    expect(formatValue(1.5, '0.###')).toBe('1.5')
    expect(formatValue(7, '000')).toBe('007')
    expect(formatValue(1234.5, '$#,##0.00')).toBe('$1,234.50')
    expect(formatValue(1.005, '0.00')).toBe('1.01')
  })
  it('formats General', () => {
    expect(formatValue(0.1 + 0.2)).toBe('0.3')
    expect(formatValue(1e21)).toBe('1E+21')
    expect(formatValue(123456789012)).toBe('1.23457E+11')
    expect(formatValue(true)).toBe('TRUE')
  })
  it('formats dates', () => {
    expect(formatValue(45292.75, 'yyyy-mm-dd hh:mm')).toBe('2024-01-01 18:00')
    expect(formatValue(45292.75, 'd-mmm-yy h:mm AM/PM')).toBe('1-Jan-24 6:00 PM')
    expect(formatValue(1.5, '[h]:mm')).toBe('36:00')
    expect(isDateFormat('m/d/yyyy')).toBe(true)
    expect(isDateFormat('#,##0.00')).toBe(false)
    expect(isDateFormat('0.00 "days"')).toBe(false)
    expect(isDateFormat('[Red]0.00')).toBe(false)
  })
  it('formats text sections', () => {
    expect(formatValue('x', '0;-0;0;"<"@">"')).toBe('<x>')
    expect(formatValue('x', '0.00')).toBe('x')
  })
})

describe('input', () => {
  it('infers types', () => {
    expect(parseInput('=A1+1')).toEqual({ formula: 'A1+1' })
    expect(parseInput('1,234.5')).toEqual({ value: 1234.5 })
    expect(parseInput('12%')).toEqual({ value: 0.12, numFmt: '0%' })
    expect(parseInput('$5')).toEqual({ value: 5, numFmt: '$#,##0.00' })
    expect(parseInput('true')).toEqual({ value: true })
    expect(parseInput("'123")).toEqual({ value: '123' })
    expect(parseInput('2024-01-01')).toEqual({ value: 45292, numFmt: 'yyyy-mm-dd' })
    expect(parseInput('hello')).toEqual({ value: 'hello' })
    expect(parseInput('1-2')).toEqual({ value: '1-2' })
    expect(parseInput('.')).toEqual({ value: '.' })
  })
  it('round-trips literals through the editor', () => {
    for (const v of [1.5, 'abc', '123', true, '=x', null]) {
      const p = parseInput(valueToInput(v))
      expect(p.formula).toBeUndefined()
      expect(p.value).toEqual(v)
    }
  })
})
