import { describe, expect, it } from 'vitest'
import { parseA1, type Scalar } from '@xyne-sheets/core'
import { Engine } from '../src'

function sheet(cells: Record<string, string | number | boolean>, engine = new Engine(), id = 's1', name = 'Sheet1') {
  engine.setSheet(id, name)
  const set = (a1: string, v: string | number | boolean | null) => {
    const p = parseA1(a1)!
    engine.setCell(id, p.row, p.col, v === null ? null : typeof v === 'string' && v.startsWith('=') ? { formula: v.slice(1) } : { value: v })
  }
  for (const [k, v] of Object.entries(cells)) set(k, v)
  engine.recalc()
  const get = (a1: string): Scalar => {
    const p = parseA1(a1)!
    return engine.getValue(id, p.row, p.col)
  }
  return { engine, set, get }
}
const calc = (formula: string, cells: Record<string, string | number | boolean> = {}) => sheet({ ...cells, Z99: '=' + formula }).get('Z99')

describe('operators', () => {
  it('follows Excel precedence', () => {
    expect(calc('1+2*3')).toBe(7)
    expect(calc('-2^2')).toBe(4)
    expect(calc('2^3^2')).toBe(64)
    expect(calc('50%*10')).toBe(5)
    expect(calc('1&2+3')).toBe('15')
    expect(calc('2*-3')).toBe(-6)
    expect(calc('(1+2)*3')).toBe(9)
  })
  it('coerces like Excel', () => {
    expect(calc('"1"+"2"')).toBe(3)
    expect(calc('1+"$4.00"')).toBe(5)
    expect(calc('"A"&TRUE')).toBe('ATRUE')
    expect(calc('TRUE+1')).toBe(2)
    expect(calc('"a"+1')).toEqual({ error: '#VALUE!', message: '"a" is not a number' })
    expect(calc('0.1+0.2')).toBe(0.3)
    expect(calc('"a"="A"')).toBe(true)
    expect(calc('1<"a"')).toBe(true)
    expect(calc('A1=0')).toBe(true)
    expect(calc('A1=""')).toBe(true)
  })
  it('produces errors', () => {
    expect(calc('1/0')).toMatchObject({ error: '#DIV/0!' })
    expect(calc('NOPE(1)')).toMatchObject({ error: '#NAME?' })
    expect(calc('1+')).toMatchObject({ error: '#ERROR!' })
    expect(calc('Other!A1')).toMatchObject({ error: '#REF!' })
    expect(calc('IFERROR(1/0,"x")')).toBe('x')
    expect(calc('ISERROR(1/0)')).toBe(true)
    expect(calc('IF(TRUE,1,1/0)')).toBe(1)
  })
})

describe('functions', () => {
  const data = { A1: 1, A2: 2, A3: 3, A4: 'x', B1: 'apple', B2: 'banana', B3: 'apple', C1: 10, C2: 20, C3: 30 }
  it('aggregates', () => {
    expect(calc('SUM(A1:A4)', data)).toBe(6)
    expect(calc('SUM(A:A)', data)).toBe(6)
    expect(calc('SUM("2",TRUE,3)')).toBe(6)
    expect(calc('AVERAGE(A1:A3)', data)).toBe(2)
    expect(calc('COUNT(A1:A4)', data)).toBe(3)
    expect(calc('COUNTA(A1:A5)', data)).toBe(4)
    expect(calc('MAX(A1:A3,10)', data)).toBe(10)
    expect(calc('MEDIAN(A1:A3)', data)).toBe(2)
    expect(calc('SUMPRODUCT(A1:A3,C1:C3)', data)).toBe(140)
    expect(calc('SUM((A1:A3>1)*C1:C3)', data)).toBe(50) // arrays flow through operators into aggregates
    expect(calc('SUMPRODUCT((A1:A3>1)*C1:C3)', data)).toBe(50)
    expect(calc('ROUND(2.675,2)')).toBe(2.68)
    expect(calc('ROUND(-1.5,0)')).toBe(-2)
    expect(calc('MOD(-1,3)')).toBe(2)
  })
  it('aggregates conditionally', () => {
    expect(calc('SUMIF(B1:B3,"apple",C1:C3)', data)).toBe(40)
    expect(calc('SUMIF(A1:A3,">1")', data)).toBe(5)
    expect(calc('COUNTIF(B1:B3,"a*")', data)).toBe(2)
    expect(calc('SUMIFS(C1:C3,B1:B3,"apple",A1:A3,">=3")', data)).toBe(30)
    expect(calc('COUNTIF(A1:A4,"<>2")', data)).toBe(3)
  })
  it('looks things up', () => {
    expect(calc('VLOOKUP("banana",B1:C3,2,FALSE)', data)).toBe(20)
    expect(calc('VLOOKUP(2.5,A1:C3,3)', data)).toBe(20)
    expect(calc('VLOOKUP("zzz",B1:C3,2,FALSE)', data)).toMatchObject({ error: '#N/A' })
    expect(calc('INDEX(C1:C3,MATCH("banana",B1:B3,0))', data)).toBe(20)
    expect(calc('XLOOKUP("banana",B1:B3,C1:C3)', data)).toBe(20)
    expect(calc('XLOOKUP("kiwi",B1:B3,C1:C3,"none")', data)).toBe('none')
    expect(calc('CHOOSE(2,"a","b")')).toBe('b')
  })
  it('handles text', () => {
    expect(calc('LEFT("hello",2)&MID("hello",2,3)&RIGHT("hello")')).toBe('heello')
    expect(calc('SUBSTITUTE("a-b-c","-","+")')).toBe('a+b+c')
    expect(calc('TEXTJOIN(",",TRUE,B1:B3)', data)).toBe('apple,banana,apple')
    expect(calc('TEXT(0.5,"0%")')).toBe('50%')
    expect(calc('PROPER("hello wORLD")')).toBe('Hello World')
    expect(calc('FIND("l","hello")')).toBe(3)
    expect(calc('LEN(TRIM("  a  b  "))')).toBe(3)
  })
  it('handles dates', () => {
    expect(calc('DATE(2024,1,31)')).toBe(45322)
    expect(calc('YEAR(45322)*100+MONTH(45322)')).toBe(202401)
    expect(calc('EDATE(DATE(2024,1,31),1)')).toBe(45351) // 29 Feb 2024
    expect(calc('EOMONTH(DATE(2024,1,15),0)')).toBe(45322)
    expect(calc('WEEKDAY(DATE(2024,1,1))')).toBe(2)
    expect(calc('DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"Y")')).toBe(3)
  })
  it('applies implicit intersection', () => {
    const s = sheet({ A1: 1, A2: 2, A3: 3, B2: '=A1:A3' })
    expect(s.get('B2')).toBe(2)
  })
})

describe('recalculation', () => {
  it('propagates through chains and ranges', () => {
    const s = sheet({ A1: 1, A2: '=A1+1', A3: '=A2*2', B1: '=SUM(A1:A3)' })
    expect(s.get('B1')).toBe(7)
    s.set('A1', 10)
    const changed = s.engine.recalc().map((c) => `${c.row},${c.col}`).sort()
    expect(changed).toEqual(['0,0', '0,1', '1,0', '2,0'])
    expect(s.get('A3')).toBe(22)
    expect(s.get('B1')).toBe(43)
  })
  it('reports only cells whose value changed', () => {
    const s = sheet({ A1: 1, B1: '=A1>0', C1: '=IF(B1,"y","n")' })
    s.set('A1', 5)
    expect(s.engine.recalc()).toHaveLength(1) // B1 recomputes to the same value, so neither it nor C1 is reported
  })
  it('clears and restores', () => {
    const s = sheet({ A1: 5, B1: '=A1*2' })
    s.set('A1', null)
    s.engine.recalc()
    expect(s.get('B1')).toBe(0)
  })
  it('detects cycles and recovers', () => {
    const s = sheet({ A1: '=B1', B1: '=A1', C1: '=A1+1', D1: 5 })
    expect(s.get('A1')).toMatchObject({ error: '#CYCLE!' })
    expect(s.get('C1')).toMatchObject({ error: '#CYCLE!' })
    expect(s.get('D1')).toBe(5)
    s.set('B1', 3)
    s.engine.recalc()
    expect(s.get('C1')).toBe(4)
    s.set('A1', '=A1')
    s.engine.recalc()
    expect(s.get('A1')).toMatchObject({ error: '#CYCLE!' })
  })
  it('survives a 20,000-deep chain without recursion', () => {
    const cells: Record<string, string | number> = { A1: 1 }
    for (let i = 2; i <= 20000; i++) cells[`A${i}`] = `=A${i - 1}+1`
    const s = sheet(cells)
    expect(s.get('A20000')).toBe(20000)
    s.set('A1', 2)
    s.engine.recalc()
    expect(s.get('A20000')).toBe(20001)
  })
  it('links sheets by name, including ones added later', () => {
    const e = new Engine()
    const a = sheet({ A1: "='My Data'!A1*2" }, e, 's1', 'Sheet1')
    expect(a.get('A1')).toMatchObject({ error: '#REF!' })
    sheet({ A1: 21 }, e, 's2', 'My Data')
    expect(a.get('A1')).toBe(42)
    e.setSheet('s2', 'Renamed')
    e.recalc()
    expect(a.get('A1')).toMatchObject({ error: '#REF!' })
  })
  it('resolves defined names and tracks their inputs', () => {
    const s = sheet({ A1: 0.2, B1: '=100*rate' })
    expect(s.get('B1')).toMatchObject({ error: '#NAME?' })
    s.engine.setName('Rate', 'Sheet1!$A$1')
    s.engine.recalc()
    expect(s.get('B1')).toBe(20)
    s.set('A1', 0.5)
    s.engine.recalc()
    expect(s.get('B1')).toBe(50)
  })
})
