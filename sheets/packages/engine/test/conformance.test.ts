import { describe, expect, it } from 'vitest'
import { parseA1, type CalcEngine, type Scalar } from '@xyne-sheets/core'
import { ENGINES } from './engines'

/**
 * The behaviour every CalcEngine must have. Each case runs against the
 * TypeScript engine and the Rust/WebAssembly engine.
 */
describe.each(ENGINES)('%s engine', (_name, make) => {
  function sheet(cells: Record<string, string | number | boolean>, engine: CalcEngine = make(), id = 's1', name = 'Sheet1') {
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

  describe('regressions found by comparing the two engines', () => {
    it('ROW and COLUMN report where a single-cell reference is', () => {
      expect(calc('ROW(A5)*100+COLUMN(C1)')).toBe(503)
      expect(calc('ROW(B7:C9)')).toBe(7)
      expect(calc('ROW()')).toBe(99)
    })
    it('MAXIFS keeps negative maxima and is 0 only when nothing matches', () => {
      const data = { A1: -5, A2: -2, A3: 4 }
      expect(calc('MAXIFS(A1:A3,A1:A3,"<0")', data)).toBe(-2)
      expect(calc('MAXIFS(A1:A3,A1:A3,">100")', data)).toBe(0)
      expect(calc('MINIFS(A1:A3,A1:A3,">100")', data)).toBe(0)
    })
    it('LEFT and RIGHT truncate fractional counts', () => {
      expect(calc('RIGHT("hello",0.5)')).toBe('')
      expect(calc('RIGHT("hello",1.9)')).toBe('o')
      expect(calc('LEFT("hello",2.9)')).toBe('he')
    })
    it('dates beyond year 9999 are errors, not crashes', () => {
      expect(calc('TEXT(1E+21,"mmm")')).toBe('########')
      expect(calc('YEAR(1E+21)')).toMatchObject({ error: '#NUM!' })
      expect(calc('YEAR(2958465)')).toBe(9999)
    })
  })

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
      expect(calc('"a"+1')).toMatchObject({ error: '#VALUE!' })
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
      expect(calc('SUM((A1:A3>1)*C1:C3)', data)).toBe(50)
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
    it('recalculates volatile functions every time', () => {
      const s = sheet({ A1: '=RAND()', B1: '=NOW()', C1: '=TODAY()', D1: '=RANDBETWEEN(5,6)' })
      const first = s.get('A1') as number
      expect(first).toBeGreaterThanOrEqual(0)
      expect(first).toBeLessThan(1)
      expect(s.get('B1')).toBeGreaterThan(45000)
      expect(Math.floor(s.get('B1') as number)).toBe(s.get('C1'))
      expect([5, 6]).toContain(s.get('D1'))
      const changed = s.engine.recalc().map((c) => `${c.row},${c.col}`)
      expect(changed).toContain('0,0')
      expect(s.get('A1')).not.toBe(first)
    })
  })

  describe('recalculation', () => {
    const keys = (cs: { row: number; col: number }[]) => [...new Set(cs.map((c) => `${c.row},${c.col}`))].sort()
    it('propagates through chains and ranges', () => {
      const s = sheet({ A1: 1, A2: '=A1+1', A3: '=A2*2', B1: '=SUM(A1:A3)' })
      expect(s.get('B1')).toBe(7)
      s.set('A1', 10)
      expect(keys(s.engine.recalc())).toEqual(['0,0', '0,1', '1,0', '2,0'])
      expect(s.get('A3')).toBe(22)
      expect(s.get('B1')).toBe(43)
    })
    it('reports only cells whose value changed', () => {
      const s = sheet({ A1: 1, B1: '=A1>0', C1: '=IF(B1,"y","n")' })
      s.set('A1', 5)
      expect(keys(s.engine.recalc())).toEqual(['0,0'])
    })
    it('clears and restores', () => {
      const s = sheet({ A1: 5, B1: '=A1*2' })
      s.set('A1', null)
      expect(keys(s.engine.recalc())).toEqual(['0,0', '0,1'])
      expect(s.get('A1')).toBeNull()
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
    it('evaluates long formulas', () => {
      const terms = Array.from({ length: 1500 }, (_, i) => `A${(i % 9) + 1}`).join('+')
      const s = sheet({ A1: 1, A2: 2, B1: '=' + terms })
      expect(s.get('B1')).toBe(167 * 3)
    })
    it('links sheets by name, including ones added later', () => {
      const e = make()
      const a = sheet({ A1: "='My Data'!A1*2" }, e, 's1', 'Sheet1')
      expect(a.get('A1')).toMatchObject({ error: '#REF!' })
      sheet({ A1: 21 }, e, 's2', 'My Data')
      expect(a.get('A1')).toBe(42)
      e.setSheet('s2', 'Renamed')
      e.recalc()
      expect(a.get('A1')).toMatchObject({ error: '#REF!' })
      e.setSheet('s2', 'MY DATA')
      e.recalc()
      expect(a.get('A1')).toBe(42)
      e.removeSheet('s2')
      expect(e.hasSheet('s2')).toBe(false)
      const changed = e.recalc()
      expect(a.get('A1')).toMatchObject({ error: '#REF!' })
      expect(changed).toContainEqual({ sheet: 's2', row: 0, col: 0 })
      expect(e.getValue('s2', 0, 0)).toBeNull()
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
      s.engine.setName('rate', null)
      s.engine.recalc()
      expect(s.get('B1')).toMatchObject({ error: '#NAME?' })
    })
    it('evaluates one-off formulas and honours the 1904 date system', () => {
      const s = sheet({ A1: 2, A2: 3 })
      expect(s.engine.evaluate('s1', 'SUM(A1:A2)*10')).toBe(50)
      expect(s.engine.evaluate('s1', '1+')).toMatchObject({ error: '#ERROR!' })
      expect(s.engine.evaluate('nope', '1')).toMatchObject({ error: '#REF!' })
      expect(s.engine.evaluate('s1', 'ROW()+COLUMN()', 4, 2)).toBe(8)
      s.engine.date1904 = true
      expect(s.engine.evaluate('s1', 'YEAR(0)')).toBe(1904)
      expect(s.engine.evaluate('s1', 'DATE(1904,1,2)')).toBe(1)
    })
    it('rejects edits to unknown sheets', () => {
      expect(() => make().setCell('nope', 0, 0, { value: 1 })).toThrow(/Unknown sheet/)
    })
    it('clears a sheet', () => {
      const s = sheet({ A1: 1, B1: '=A1+1' })
      s.engine.clearSheet('s1')
      expect(s.get('A1')).toBeNull()
      expect(keys(s.engine.recalc())).toEqual(['0,0', '0,1'])
      s.set('C1', '=A1+5')
      s.engine.recalc()
      expect(s.get('C1')).toBe(5)
    })
  })
  describe('formulas that return an array', () => {
    const grid = (t: { get(a1: string): Scalar }, cells: string[]) => cells.map((c) => t.get(c))

    it('fill the cells below and to the right, and other formulas can read those cells', () => {
      const t = sheet({ A1: '=SEQUENCE(3,2)', D1: '=SUM(A1:B3)', D2: '=B3*10' })
      expect(grid(t, ['A1', 'B1', 'A2', 'B2', 'A3', 'B3'])).toEqual([1, 2, 3, 4, 5, 6])
      expect(t.get('D1')).toBe(21)
      expect(t.get('D2')).toBe(60)
      expect(t.get('A4')).toBeNull()
    })

    it('report the filled cells as changed, and again when they change or go', () => {
      const t = sheet({ A1: 2, C1: '=SEQUENCE(A1)' })
      t.set('A1', 3)
      const grew = t.engine.recalc().map((c) => `${c.row},${c.col}`)
      expect(grew).toContain('2,2') // C3 appeared
      t.set('A1', 1)
      const shrank = t.engine.recalc().map((c) => `${c.row},${c.col}`)
      expect(shrank).toEqual(expect.arrayContaining(['1,2', '2,2']))
      expect(grid(t, ['C1', 'C2', 'C3'])).toEqual([1, null, null])
    })

    it('follow their inputs: an edit upstream moves through the array into its readers', () => {
      const t = sheet({ A1: 10, A2: 20, A3: 30, C1: '=A1:A3*2', E1: '=SUM(C1:C3)', E2: '=C3+1' })
      expect(grid(t, ['C1', 'C2', 'C3', 'E1', 'E2'])).toEqual([20, 40, 60, 120, 61])
      t.set('A3', 5)
      t.engine.recalc()
      expect(grid(t, ['C3', 'E1', 'E2'])).toEqual([10, 70, 11])
    })

    it('show #SPILL! when something is in the way, and fill in once it is cleared', () => {
      const t = sheet({ A1: '=SEQUENCE(3)', A2: 'in the way' })
      expect(t.get('A1')).toMatchObject({ error: '#SPILL!' })
      expect(grid(t, ['A2', 'A3'])).toEqual(['in the way', null])
      t.set('A2', null)
      t.engine.recalc()
      expect(grid(t, ['A1', 'A2', 'A3'])).toEqual([1, 2, 3])
      // Typing over a filled cell blocks the array again.
      t.set('A3', 99)
      t.engine.recalc()
      expect(grid(t, ['A1', 'A2', 'A3'])).toEqual([{ error: '#SPILL!' }, null, 99].map((v) => (v && typeof v === 'object' ? expect.objectContaining(v) : v)))
    })

    it('give back their cells when the formula is replaced or removed', () => {
      const t = sheet({ A1: '=SEQUENCE(2,2)', D1: '=COUNTA(A1:B2)' })
      expect(t.get('D1')).toBe(4)
      t.set('A1', 7)
      t.engine.recalc()
      expect(grid(t, ['A1', 'B1', 'A2', 'B2', 'D1'])).toEqual([7, null, null, null, 1])
      t.set('A1', '=SEQUENCE(2,2)')
      t.engine.recalc()
      t.set('A1', null)
      t.engine.recalc()
      expect(grid(t, ['A1', 'B1', 'A2', 'B2', 'D1'])).toEqual([null, null, null, null, 0])
    })

    it('settle two arrays that want the same cell by position, whichever is entered first', () => {
      for (const order of [['A1', 'B1'], ['B1', 'A1']]) {
        const cells: Record<string, string> = { A1: '=SEQUENCE(1,3)', B1: '=SEQUENCE(3)' }
        const t = sheet({ [order[0]!]: cells[order[0]!]! })
        t.set(order[1]!, cells[order[1]!]!)
        t.engine.recalc()
        // B1 holds a formula of its own, so the array from A1 cannot cross it; the one from B1 fits.
        expect(t.get('A1')).toMatchObject({ error: '#SPILL!' })
        expect(grid(t, ['B1', 'B2', 'B3'])).toEqual([1, 2, 3])
      }
      for (const order of [['A2', 'B1'], ['B1', 'A2']]) {
        // Two arrays crossing at B2: the one nearer the top-left (B1, going down) keeps the cell.
        const cells: Record<string, string> = { A2: '=SEQUENCE(1,3)', B1: '=SEQUENCE(3)' }
        const t = sheet({ [order[0]!]: cells[order[0]!]! })
        t.set(order[1]!, cells[order[1]!]!)
        t.engine.recalc()
        expect(grid(t, ['B1', 'B2', 'B3'])).toEqual([1, 2, 3])
        expect(t.get('A2')).toMatchObject({ error: '#SPILL!' })
        expect(t.get('C2')).toBeNull()
        // Remove the winner: the other one fills in.
        t.set('B1', null)
        t.engine.recalc()
        expect(grid(t, ['A2', 'B2', 'C2', 'B3'])).toEqual([1, 2, 3, null])
      }
    })

    it('leave a plain range reference alone: it still picks the value on its own row', () => {
      const t = sheet({ A1: 10, A2: 20, A3: 30, C2: '=A1:A3', D5: '=A1:A3' })
      expect(t.get('C2')).toBe(20)
      expect(t.get('C3')).toBeNull()
      expect(t.get('D5')).toBe(10)
      expect(sheet({ A1: 10, A2: 20, C1: '=ARRAYFORMULA(A1:A2)' }).get('C2')).toBe(20)
    })

    it('SEQUENCE, TRANSPOSE and array arithmetic', () => {
      expect(grid(sheet({ A1: '=SEQUENCE(2,3,10,5)' }), ['A1', 'B1', 'C1', 'A2', 'B2', 'C2'])).toEqual([10, 15, 20, 25, 30, 35])
      expect(grid(sheet({ A1: '=TRANSPOSE({1,2,3})' }), ['A1', 'A2', 'A3', 'B1'])).toEqual([1, 2, 3, null])
      expect(grid(sheet({ A1: '=SEQUENCE(3)^2' }), ['A1', 'A2', 'A3'])).toEqual([1, 4, 9])
      expect(calc('SEQUENCE(0)')).toMatchObject({ error: '#NUM!' })
      expect(calc('SUM(SEQUENCE(100))')).toBe(5050)
      expect(calc('SEQUENCE(1)')).toBe(1)
    })

    it('FILTER keeps the rows that pass, or the columns when the condition lies along the top', () => {
      const data = { A1: 'a', B1: 5, A2: 'b', B2: 12, A3: 'c', B3: 20 }
      const t = sheet({ ...data, D1: '=FILTER(A1:B3,B1:B3>10)' })
      expect(grid(t, ['D1', 'E1', 'D2', 'E2', 'D3'])).toEqual(['b', 12, 'c', 20, null])
      expect(grid(sheet({ ...data, D1: '=FILTER(A1:B3,{FALSE,TRUE})' }), ['D1', 'D2', 'D3', 'E1'])).toEqual([5, 12, 20, null])
      expect(calc('FILTER(A1:B3,B1:B3>100)', data)).toMatchObject({ error: '#N/A' })
      expect(calc('FILTER(A1:B3,B1:B3>100,"none")', data)).toBe('none')
      expect(calc('FILTER(A1:B3,B1:B2>1)', data)).toMatchObject({ error: '#VALUE!' })
      expect(calc('SUM(FILTER(B1:B3,A1:A3<>"b"))', data)).toBe(25)
    })

    it('SORT orders rows by a column, numbers before text, blanks last, ties in their original order', () => {
      const data = { A1: 'pear', B1: 3, A2: 'Apple', B2: 1, A3: 'fig', B3: 3, A5: 'kiwi', B5: 2 }
      const col = (formula: string, cells: string[]) => grid(sheet({ ...data, D1: '=' + formula }), cells)
      expect(col('SORT(A1:B5)', ['D1', 'D2', 'D3', 'D4', 'D5'])).toEqual(['Apple', 'fig', 'kiwi', 'pear', 0].slice(0, 4).concat([null as never]))
      expect(col('SORT(A1:B5,2)', ['D1', 'D2', 'D3', 'D4'])).toEqual(['Apple', 'kiwi', 'pear', 'fig'])
      expect(col('SORT(A1:B5,2,-1)', ['D1', 'D2', 'D3', 'D4', 'D5'])).toEqual(['pear', 'fig', 'kiwi', 'Apple', null])
      expect(col('SORT(A1:B5,2,FALSE)', ['E1', 'E2'])).toEqual([3, 3])
      expect(col('SORT({3;"b";1;"a";TRUE})', ['D1', 'D2', 'D3', 'D4', 'D5'])).toEqual([1, 3, 'a', 'b', true])
      expect(calc('SORT(A1:B5,3)', data)).toMatchObject({ error: '#VALUE!' })
    })

    it('UNIQUE keeps the first of each row, ignoring case; COUNTUNIQUE counts distinct values', () => {
      const data = { A1: 'x', A2: 'X', A3: 'y', A4: 1, A5: 1, B1: 1, B2: 1, B3: 1, B4: 1, B5: 2 }
      expect(grid(sheet({ ...data, D1: '=UNIQUE(A1:A5)' }), ['D1', 'D2', 'D3', 'D4'])).toEqual(['x', 'y', 1, null])
      expect(grid(sheet({ ...data, D1: '=UNIQUE(A1:B5)' }), ['D1', 'E1', 'D2', 'D3', 'E3', 'D4', 'E4', 'D5'])).toEqual(['x', 1, 'y', 1, 1, 1, 2, null])
      expect(calc('COUNTUNIQUE(A1:A5)', data)).toBe(3)
      expect(calc('COUNTUNIQUE(1,1,"a","A",TRUE)')).toBe(3)
      expect(calc('ROWS(UNIQUE(A1:A5))', data)).toBe(3)
    })

    it('an array that reads itself settles instead of looping forever', () => {
      const t = sheet({ A1: '=SEQUENCE(COUNTA(A2:A9)+2)' })
      // Each round makes it one longer until it would leave the counted range; it must stop either way.
      expect(typeof t.get('A1') === 'number' || t.get('A1') !== null).toBe(true)
    })
  })
  describe('the wider function library', () => {
    it('trigonometry', () => {
      expect(calc('SIN(PI()/2)')).toBe(1)
      expect(calc('COS(0)')).toBe(1)
      expect(calc('ROUND(TAN(PI()/4),10)')).toBe(1)
      expect(calc('ROUND(DEGREES(ATAN2(1,1)),6)')).toBe(45)
      expect(calc('RADIANS(180)')).toBeCloseTo(Math.PI, 12)
      expect(calc('ROUND(DEGREES(ACOS(0)),6)')).toBe(90)
      expect(calc('ASIN(2)')).toMatchObject({ error: '#NUM!' })
      expect(calc('ATAN2(0,0)')).toMatchObject({ error: '#DIV/0!' })
      expect(calc('TANH(0)')).toBe(0)
    })

    it('whole-number arithmetic and rounding', () => {
      expect(calc('QUOTIENT(-7,2)')).toBe(-3)
      expect(calc('GCD(12,18,30)')).toBe(6)
      expect(calc('LCM(4,6)')).toBe(12)
      expect(calc('FACT(5)')).toBe(120)
      expect(calc('COMBIN(5,2)')).toBe(10)
      expect(calc('COMBIN(50,25)')).toBe(126410606437752)
      expect(calc('MROUND(10,3)')).toBe(9)
      expect(calc('MROUND(1.3,0.2)')).toBe(1.4)
      expect(calc('MROUND(10,-3)')).toMatchObject({ error: '#NUM!' })
      expect([calc('EVEN(1)'), calc('EVEN(-1)'), calc('EVEN(2)'), calc('ODD(2)'), calc('ODD(-2)'), calc('ODD(0)')]).toEqual([2, -2, 2, 3, -3, 1])
      expect(calc('SUMSQ(3,4)')).toBe(25)
      expect([calc('ISEVEN(4)'), calc('ISEVEN(3)'), calc('ISODD(-3)'), calc('ISODD(2)')]).toEqual([true, false, true, false])
    })

    it('statistics', () => {
      expect(calc('MODE(1,2,2,1)')).toBe(1) // the first of the tied values
      expect(calc('MODE(1,2,3)')).toMatchObject({ error: '#N/A' })
      expect(calc('RANK(3,{10,3,7,3})')).toBe(3)
      expect(calc('RANK(3,{10,3,7,3},1)')).toBe(1)
      expect(calc('RANK(4,{10,3,7})')).toMatchObject({ error: '#N/A' })
      expect(calc('PERCENTILE({1,2,3,4},0.5)')).toBe(2.5)
      expect(calc('PERCENTILE({4,1,3,2},0.25)')).toBe(1.75)
      expect(calc('QUARTILE({1,2,3,4,5},3)')).toBe(4)
      expect(calc('AVEDEV(1,2,3,4)')).toBe(1)
      expect(calc('GEOMEAN(2,8)')).toBe(4)
      expect(calc('GEOMEAN(0,8)')).toMatchObject({ error: '#NUM!' })
    })

    it('text', () => {
      expect(calc('CHAR(65)&CHAR(97)')).toBe('Aa')
      expect(calc('CODE("Apple")')).toBe(65)
      expect(calc('UNICODE(UNICHAR(8364))')).toBe(8364)
      expect(calc('UNICHAR(55296)')).toMatchObject({ error: '#VALUE!' })
      expect(calc('CLEAN("a"&CHAR(10)&"b")')).toBe('ab')
      expect(calc('JOIN("-",1,"b",TRUE)')).toBe('1-b-TRUE')
      expect(calc('JOIN(", ",A1:B2)', { A1: 'a', B1: 'b', A2: 'c', B2: 'd' })).toBe('a, b, c, d')
    })

    it('SPLIT gives one cell per piece, across', () => {
      const t = sheet({ A1: 'red, green;blue', B2: '=SPLIT(A1,", ;")', B3: '=SPLIT("1,2,,3",",")', B4: '=SPLIT("a--b","--",FALSE)', B5: '=SPLIT("a,,b",",",TRUE,FALSE)' })
      expect(['B2', 'C2', 'D2', 'E2'].map((c) => t.get(c))).toEqual(['red', 'green', 'blue', null])
      // Pieces that look like numbers are numbers, so they can be added up.
      expect(['B3', 'C3', 'D3'].map((c) => t.get(c))).toEqual([1, 2, 3])
      expect(['B4', 'C4', 'D4'].map((c) => t.get(c))).toEqual(['a', 'b', null])
      expect(['B5', 'C5', 'D5'].map((c) => t.get(c))).toEqual(['a', '', 'b'])
      expect(calc('SUM(SPLIT("1,2,3.5",","))')).toBe(6.5)
      expect(calc('SPLIT("abc","")')).toMatchObject({ error: '#VALUE!' })
    })

    it('weeks and working days', () => {
      // 1 January 2024 was a Monday.
      expect(calc('WEEKNUM(DATE(2024,1,1))')).toBe(1)
      expect(calc('WEEKNUM(DATE(2024,1,7))')).toBe(2) // Sunday starts week 2
      expect(calc('WEEKNUM(DATE(2024,1,7),2)')).toBe(1) // with weeks starting on Monday it is still week 1
      expect(calc('ISOWEEKNUM(DATE(2021,1,3))')).toBe(53) // belongs to the last ISO week of 2020
      expect(calc('ISOWEEKNUM(DATE(2024,12,30))')).toBe(1)
      expect(calc('NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,31))')).toBe(23)
      expect(calc('NETWORKDAYS(DATE(2024,1,31),DATE(2024,1,1))')).toBe(-23)
      expect(calc('NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,31),DATE(2024,1,15))')).toBe(22)
      expect(calc('NETWORKDAYS(DATE(2024,1,6),DATE(2024,1,7))')).toBe(0) // a weekend
      expect(calc('WORKDAY(DATE(2024,1,5),1)=DATE(2024,1,8)')).toBe(true) // Friday + 1 = Monday
      expect(calc('WORKDAY(DATE(2024,1,8),-1)=DATE(2024,1,5)')).toBe(true)
      expect(calc('WORKDAY(DATE(2024,1,5),1,DATE(2024,1,8))=DATE(2024,1,9)')).toBe(true)
    })

    it('loans and investments', () => {
      expect(calc('ROUND(PMT(0.05/12,360,200000),2)')).toBe(-1073.64)
      expect(calc('PMT(0,10,1000)')).toBe(-100)
      expect(calc('ROUND(FV(0.05,10,-100),2)')).toBe(1257.79)
      expect(calc('ROUND(PV(0.05,10,-100),2)')).toBe(772.17)
      expect(calc('ROUND(NPV(0.1,-1000,300,400,500),2)')).toBe(-19.12) // -909.09 + 247.93 + 300.53 + 341.51
      expect(calc('NPV(-1,1)')).toMatchObject({ error: '#DIV/0!' })
      expect(calc('PMT(0.1,0,1000)')).toMatchObject({ error: '#NUM!' })
    })
  })
  describe('SUBTOTAL and hidden rows', () => {
    const data = { A1: 10, A2: 20, A3: 30, A4: 'text', A5: 40 }

    it('aggregates like the plain functions when nothing is hidden', () => {
      expect(calc('SUBTOTAL(9,A1:A5)', data)).toBe(100)
      expect(calc('SUBTOTAL(1,A1:A5)', data)).toBe(25)
      expect(calc('SUBTOTAL(2,A1:A5)', data)).toBe(4)
      expect(calc('SUBTOTAL(3,A1:A5)', data)).toBe(5)
      expect(calc('SUBTOTAL(4,A1:A5)', data)).toBe(40)
      expect(calc('SUBTOTAL(5,A1:A5)', data)).toBe(10)
      expect(calc('SUBTOTAL(6,A1:A2)', data)).toBe(200)
      expect(calc('SUBTOTAL(109,A1:A5)', data)).toBe(100)
      expect(calc('SUBTOTAL(9,A1:A2,A5)', data)).toBe(70)
      expect(calc('SUBTOTAL(12,A1:A5)', data)).toMatchObject({ error: '#VALUE!' })
      expect(calc('SUBTOTAL(9)', data)).toMatchObject({ error: '#VALUE!' })
      expect(calc('SUBTOTAL(1,A4:A4)', data)).toMatchObject({ error: '#DIV/0!' }) // a range holding only text has nothing to average
    })

    it('leaves out filtered rows always, and rows hidden by hand only for codes above 100', () => {
      const t = sheet({ ...data, C1: '=SUBTOTAL(9,A1:A5)', C2: '=SUBTOTAL(109,A1:A5)', C3: '=SUBTOTAL(103,A1:A5)', C4: '=SUM(A1:A5)' })
      t.engine.setRowHidden('s1', 1, 0, true) // row 2 hidden by hand
      const changed = t.engine.recalc().map((c) => `${c.row},${c.col}`)
      expect([t.get('C1'), t.get('C2'), t.get('C3'), t.get('C4')]).toEqual([100, 80, 4, 100])
      // Only the formulas that ask about visibility were recalculated.
      expect(changed).toContain('1,2')
      expect(changed).not.toContain('3,2')

      t.engine.setRowHidden('s1', 2, 1, true) // row 3 filtered out
      t.engine.recalc()
      expect([t.get('C1'), t.get('C2'), t.get('C3'), t.get('C4')]).toEqual([70, 50, 3, 100])

      // A row both hidden and filtered stays out until both are lifted.
      t.engine.setRowHidden('s1', 2, 0, true)
      t.engine.setRowHidden('s1', 2, 1, false)
      t.engine.recalc()
      expect([t.get('C1'), t.get('C2')]).toEqual([100, 50])
      t.engine.setRowHidden('s1', 2, 0, false)
      t.engine.setRowHidden('s1', 1, 0, false)
      t.engine.recalc()
      expect([t.get('C1'), t.get('C2'), t.get('C3')]).toEqual([100, 100, 5])
    })

    it('forgets hidden rows when the sheet is cleared, and ignores errors only when counting', () => {
      const t = sheet({ A1: 1, A2: '=1/0', A3: 3, C1: '=SUBTOTAL(9,A1:A3)', C2: '=SUBTOTAL(2,A1:A3)', C3: '=SUBTOTAL(3,A1:A3)' })
      expect(t.get('C1')).toMatchObject({ error: '#DIV/0!' })
      expect([t.get('C2'), t.get('C3')]).toEqual([2, 3])
      t.engine.setRowHidden('s1', 1, 1, true)
      t.engine.recalc()
      expect(t.get('C1')).toBe(4) // the row with the error is filtered out
      t.engine.clearSheet('s1')
      t.set('A1', 1)
      t.set('A2', 2)
      t.set('C1', '=SUBTOTAL(9,A1:A2)')
      t.engine.recalc()
      expect(t.get('C1')).toBe(3)
    })
  })
})
