import { describe, expect, it } from 'vitest'
import { isError, type CalcEngine, type CellInput, type Scalar } from '@xyne-sheets/core'
import { ENGINES } from './engines'

/**
 * Differential tests: the two engines are fed the same workbook and must agree
 * on every value. The TypeScript engine is the reference; where its behaviour
 * is a quirk, the Rust engine reproduces the quirk.
 */

const [[, makeTs], [, makeWasm]] = ENGINES as [[string, () => CalcEngine], [string, () => CalcEngine]]

function same(a: Scalar, b: Scalar): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true
    return a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b))
  }
  if (isError(a) || isError(b)) return isError(a) && isError(b) && a.error === b.error
  return a === b
}
const show = (v: Scalar) => (isError(v) ? v.error : JSON.stringify(v))

// ---------- fixture ----------

const NUMS = [1, 2, 3, 4.5, -2, 0, 10, 100, 0.1, 7]
const TEXTS = ['apple', 'banana', 'Apple', 'cherry', '', 'date', '12', 'x y', 'über', 'a*b']
const MIXED: Scalar[] = [true, false, 'text', 5, null, { error: '#N/A' }, 3.14159, '1,234', '50%', -0]
const DATES = [45292, 45322.75, 60, 61, 1, 0.5, 44000.123456, 36526, 59, 2958465]
const FORMULA_COL = 30

function fixture(e: CalcEngine): void {
  e.setSheet('d', 'Data')
  e.setSheet('m', 'My Data')
  const put = (sheet: string, row: number, col: number, v: Scalar) => e.setCell(sheet, row, col, v === null ? null : { value: v })
  for (let r = 0; r < 10; r++) {
    put('d', r, 0, NUMS[r]!)
    put('d', r, 1, TEXTS[r]!)
    put('d', r, 2, MIXED[r]!)
    put('d', r, 3, DATES[r]!)
  }
  for (let r = 0; r < 5; r++) {
    put('d', r, 4, (r + 1) * 10)
    put('d', r, 5, 'acegi'[r]!)
    put('m', r, 0, r * 10 + 5)
  }
  put('m', 0, 1, 'other sheet')
  put('m', 1, 1, 2)
  e.setName('rate', 'Data!$A$9')
  e.setName('Total', 'SUM(Data!$A$1:$A$10)')
  e.setName('loop', 'loop+1')
  e.setName('broken', '1+')
  e.setName('local', 'A1*2')
}

// ---------- corpus ----------

const OPERATORS = [
  '1+2*3', '-2^2', '2^3^2', '50%*10', '1&2+3', '2*-3', '(1+2)*3', '"1"+"2"', '1+"$4.00"', '"A"&TRUE', 'TRUE+1', '"a"+1', '0.1+0.2',
  '"a"="A"', '1<"a"', 'A5000=0', 'A5000=""', '1/0', '0^-1', '0^0', '2^0.5', '-A1', '+B1', '+C6', '-C6', 'A1:A3*2', '-A1:A3', 'A1:A10%', '10%%',
  '1=1', '1<>1', '"b">"a"', 'TRUE>"zzz"', 'TRUE=1', 'FALSE<TRUE', '1e3+1', '1.5e-3*2', '.5+.5', '1e308*10', '"x"&A9', 'A4&""', 'C10&""',
  '3-"1,000"', '"12%"*100', '" 5 "+1', '"5 %"+1', '"1e2"+1', '"$-5"+1', '"-$5"+1', '"(5)"+1', '"TRUE"+1', '#N/A+1', '#DIV/0!', 'IFERROR(#REF!,"r")',
  'A1+C6', 'C6&"x"', 'C6=C6', '5>C6', '{1,2;3,4}', '{1,2;3,4}*2', 'SUM({1,2;3,4}*{10;100})', 'SUM({1,2,3}+{1,2})', '"a"&{1,2}', 'SUM({1,2;3})',
  '1+2+3+4+5-6*7/8^2', '2^-1', '-2^-2', '--3', '-+-3', '1--1', '3%^2', '-3%', '"3"%', '1<2=TRUE', '1&1=11', '"11"=1&1', '2>=2', '2<=1', '"a"<>"A"',
  'A5000&"x"', 'A5000+A5001', 'A5000<A1', 'A5000>B1', 'A5000=FALSE', '1.0000000000000001=1', '9007199254740993+0', '0.1*3', '1/3*3', '1e-320*1',
  '123456789.123456789*1', '1e15+0.3', '-0+0', '0*-1', '5/-0', 'B5=""', 'B5=0', 'C5=B5', '"é"="É"', '"ß"="SS"', '"a"<"B"', '"Z"<"a"',
]

const MATH = [
  'SUM(A1:A10)', 'SUM(A:A)', 'SUM(A1:C10)', 'SUM("2",TRUE,3)', 'SUM(B1:B10)', 'SUM(C1:C10)', 'SUM(A1,B7)', 'SUM(A1,B1)', 'SUM(A1:B10,E1:E5,5)',
  'PRODUCT(A1:A4)', 'PRODUCT(E1:E5)', 'PRODUCT(B1:B3)', 'AVERAGE(A1:A10)', 'AVERAGE(B1:B5)', 'AVERAGE(A1:A3,10)', 'MIN(A1:A10)', 'MAX(A1:A10)',
  'MIN(B1:B3)', 'MAX(B1:B3,-5)', 'MIN("3",TRUE)', 'COUNT(A1:C10)', 'COUNT("1","a",TRUE,2)', 'COUNT(C6)', 'COUNTA(A1:C10)', 'COUNTA(B5,"",1)',
  'COUNTBLANK(A1:C10)', 'COUNTBLANK(B5)', 'COUNTBLANK(B1:B10)', 'COUNTBLANK("")', 'COUNTBLANK(A5000)', 'COUNTBLANK(INDEX(A1:C10,5,0))',
  'MEDIAN(A1:A10)', 'MEDIAN(E1:E5)', 'MEDIAN(B1:B3)', 'STDEV(A1:A10)', 'STDEVP(A1:A10)', 'VAR(A1:A10)', 'VARP(A1:A10)', 'STDEV.S(E1:E5)',
  'STDEV.P(E1:E5)', 'VAR.S(E1:E5)', 'VAR.P(E1:E5)', 'STDEV(1)', 'VARP(B1:B2)', 'LARGE(A1:A10,1)', 'LARGE(A1:A10,3)', 'LARGE(A1:A10,11)',
  'LARGE(A1:A10,0)', 'LARGE(A1:A10,1.5)', 'SMALL(A1:A10,1)', 'SMALL(A1:A10,10)', 'SMALL(A1:A10,-1)', 'SMALL(C1:C10,1)',
  'SUMPRODUCT(A1:A5,E1:E5)', 'SUMPRODUCT(A1:A5,E1:E4)', 'SUMPRODUCT((A1:A10>2)*A1:A10)', 'SUMPRODUCT(A1:A10>2)', 'SUMPRODUCT(B1:B5,E1:E5)',
  'SUMPRODUCT(C1:C5)', 'SUMPRODUCT(C1:C10)', 'SUMPRODUCT(5,6)', 'ABS(-3.5)', 'ABS("x")', 'ABS("-4")', 'SIGN(-2)', 'SIGN(0)', 'SIGN(3)', 'SQRT(16)',
  'SQRT(-1)', 'SQRT(2)', 'POWER(2,10)', 'POWER(0,-1)', 'POWER(-8,1/3)', 'POWER(2,0.5)', 'POWER(1,1e999)', 'EXP(1)', 'EXP(1000)', 'EXP(-1000)', 'LN(1)',
  'LN(0)', 'LN(10)', 'LOG10(1000)', 'LOG10(0)', 'LOG10(0.001)', 'LOG(8,2)', 'LOG(100)', 'LOG(8,1)', 'LOG(-1)', 'LOG(8,-2)', 'LOG(8,)', 'PI()', 'PI()*2',
  'INT(3.7)', 'INT(-3.7)', 'TRUNC(3.789)', 'TRUNC(3.789,2)', 'TRUNC(-3.789,1)', 'TRUNC(1234.5,-2)', 'TRUNC(5,)', 'ROUND(2.675,2)', 'ROUND(-1.5,0)',
  'ROUND(1.005,2)', 'ROUND(1234.567,-2)', 'ROUND(0.5,0)', 'ROUND(1.5,0)', 'ROUND(2.5,0)', 'ROUND(-2.5,0)', 'ROUND(5,400)', 'ROUND(5,-400)',
  'ROUND(1.23456789012345678,10)', 'ROUND(1e20,2)', 'ROUND(0.000123456,7)', 'ROUND(-0.4,0)', 'ROUNDUP(1.1,0)', 'ROUNDUP(-1.1,0)', 'ROUNDUP(1.001,2)',
  'ROUNDUP(1.1,1)', 'ROUNDDOWN(1.9,0)', 'ROUNDDOWN(-1.9,0)', 'ROUNDDOWN(1.999,2)', 'ROUNDDOWN(0.3,1)', 'MOD(-1,3)', 'MOD(10,3)', 'MOD(10,-3)',
  'MOD(5.5,2)', 'MOD(1,0)', 'MOD(0.3,0.1)', 'FLOOR(7.3)', 'FLOOR(7.3,2)', 'FLOOR(-7.3,2)', 'FLOOR(7.3,0)', 'FLOOR(0.7,0.1)', 'FLOOR(1/0,0)',
  'CEILING(7.3)', 'CEILING(7.3,2)', 'CEILING(-7.3,2)', 'CEILING(0.7,0.1)', 'CEILING(7,0)', 'CEILING(-0.5)', 'RANDBETWEEN(3,3)', 'RANDBETWEEN(5,1)',
]

const CONDITIONAL = [
  'SUMIF(B1:B10,"apple",A1:A10)', 'SUMIF(A1:A10,">1")', 'SUMIF(A1:A10,">=2",E1:E5)', 'SUMIF(A1:A10,"<>2")', 'SUMIF(A1:A10,2)', 'SUMIF(B1:B10,"a*",A1:A10)',
  'SUMIF(B1:B10,"?pple",A1:A10)', 'SUMIF(B1:B10,"a~*b",A1:A10)', 'SUMIF(B1:B10,"",A1:A10)', 'SUMIF(B1:B10,"<>",A1:A10)', 'SUMIF(B1:B10,"=12",A1:A10)',
  'SUMIF(C1:C10,TRUE,A1:A10)', 'SUMIF(C1:C10,"true",A1:A10)', 'SUMIF(C1:C10,"<>true",A1:A10)', 'SUMIF(B1:B10,">b",A1:A10)', 'SUMIF(B1:B10,"<=banana",A1:A10)',
  'SUMIF(A1:A10,"<0")', 'SUMIF(A1:A10,C6)', 'SUMIF(A1:A10,A5000)', 'SUMIF(A1:A10,">1",C1:C10)', 'SUMIF(A1:A10,"<1",C1:C10)', 'SUMIF(A1:A10,">1",)',
  'SUMIF(B1:B10,"Ü*",A1:A10)', 'SUMIF(B1:B10,"*",A1:A10)', 'SUMIF(B1:B10,"<>a*",A1:A10)', 'SUMIF(A1:A10,"> 1")', 'SUMIF(A1:A10,"=")', 'SUMIF(A1:A10,"<")',
  'COUNTIF(A1:A10,">1")', 'COUNTIF(B1:B10,"*")', 'COUNTIF(B1:B10,"*e*")', 'COUNTIF(A1:C10,"<>")', 'COUNTIF(C1:C10,"#N/A")', 'COUNTIF(A1:A10,"=0")',
  'COUNTIF(A1:A10,"0")', 'COUNTIF(B1:B10,"12")', 'COUNTIF(B1:B10,12)', 'COUNTIF(A1:A10,"1e2")', 'COUNTIF(A1:A10,"<=4.5")', 'COUNTIF(C1:C10,FALSE)',
  'COUNTIF(C1:C10,"50%")', 'COUNTIF(C1:C10,0.5)', 'COUNTIF(C1:C10,"<>50%")', 'COUNTIF(A:C,">0")', 'COUNTIF(5,5)', 'COUNTIF("a","A")',
  'COUNTIFS(A1:A10,">1",B1:B10,"<>apple")', 'COUNTIFS(A1:A10,">1",A1:A10,"<10")', 'COUNTIFS(A1:A10,">1",B1:B10)', 'AVERAGEIF(A1:A10,">1")',
  'AVERAGEIF(A1:A10,">1000")', 'AVERAGEIF(B1:B10,"apple",A1:A10)', 'SUMIFS(A1:A10,B1:B10,"apple",A1:A10,">=3")', 'SUMIFS(A1:A10,A1:A10,">0",A1:A10,"<5")',
  'AVERAGEIFS(A1:A10,A1:A10,">0")', 'AVERAGEIFS(A1:A10,A1:A10,">1000")', 'MAXIFS(A1:A10,A1:A10,"<5")', 'MAXIFS(A1:A10,A1:A10,"<0")',
  'MINIFS(A1:A10,A1:A10,">5")', 'MINIFS(A1:A10,A1:A10,">5000")', 'SUMIFS(E1:E5,A1:A10,">1")', 'SUMIFS(A1:A10,E1:E5,">10")',
]

const LOGICAL = [
  'IF(TRUE,1,1/0)', 'IF(FALSE,1/0,2)', 'IF(1,"y")', 'IF(0,"y")', 'IF("true",1,2)', 'IF("x",1,2)', 'IF(A5000,1,2)', 'IF(,1,2)', 'IF(TRUE,,2)', 'IF(A1:A3,"m","n")',
  'IF(TRUE,A1:A3)', 'SUM(IF(TRUE,A1:A3))', 'IF(C6,1,2)', 'IFS(FALSE,1,TRUE,2)', 'IFS(FALSE,1)', 'IFS(1/0,1)', 'IFS(TRUE)', 'IFERROR(1/0,"x")', 'IFERROR(1,"x")',
  'IFERROR(C6,"na")', 'IFERROR(A1:A3,"x")', 'IFNA(C6,"na")', 'IFNA(1/0,"na")', 'IFNA(NA(),"na")', 'IFERROR(1/0)', 'IFERROR(1/0,1/0)', 'IFERROR(nosuch,"nm")',
  'SWITCH(2,1,"a",2,"b")', 'SWITCH(3,1,"a",2,"b","dflt")', 'SWITCH(3,1,"a",2,"b")', 'SWITCH("A","a",1)', 'SWITCH(C6,1,2)', 'SWITCH(1,C6,2)', 'SWITCH(1)',
  'CHOOSE(2,"a","b")', 'CHOOSE(3,"a","b")', 'CHOOSE(0,"a")', 'CHOOSE(1.9,"a","b")', 'CHOOSE("2","a","b")', 'SUM(CHOOSE(1,A1:A3,E1:E5))',
  'AND(TRUE,1,"true")', 'AND(A1:A3)', 'AND(B1:B3)', 'AND(TRUE,"x")', 'OR(FALSE,0)', 'OR(A6,B1:B3)', 'XOR(TRUE,TRUE,TRUE)', 'XOR(TRUE,TRUE)', 'AND(C1:C2)',
  'OR(C1:C5)', 'AND(C6)', 'OR(C1:C10)', 'AND(A5000)', 'OR(A5000,TRUE)', 'NOT(TRUE)', 'NOT(0)', 'NOT("x")', 'NOT(A5000)', 'NOT("false")', 'TRUE()', 'FALSE()',
]

const TEXT_FNS = [
  'CONCAT("a",1,TRUE)', 'CONCAT(A1:A3,B1:B3)', 'CONCAT(A:A)', 'CONCAT(A:B)', 'CONCATENATE("x","y")', 'CONCAT(C1:C10)', 'CONCAT(0.1+0.2,1e21,1e-10,123456789012)',
  'TEXTJOIN(",",TRUE,B1:B10)', 'TEXTJOIN(",",FALSE,B1:B10)', 'TEXTJOIN("-",TRUE,A1:A3,"z",B1:B2)', 'TEXTJOIN(1,0,"a","b")', 'TEXTJOIN(",",,A5000,"x")',
  'LEN("hello")', 'LEN("")', 'LEN(12345)', 'LEN("über")', 'LEN("😀")', 'LEN(TRUE)', 'UPPER("abc ß")', 'LOWER("ÀBC")', 'UPPER(1.5)', 'PROPER("hello wORLD")',
  'PROPER("o\'neil mc-donald 3rd x2y")', 'PROPER("éa b")', 'TRIM("  a  b  ")', 'TRIM(" ")', 'TRIM("   ")', 'TRIM("a")', 'TRIM(" a\tb ")', 'LEFT("hello",2)', 'LEFT("hello")',
  'LEFT("hello",0)', 'LEFT("hello",99)', 'LEFT("hello",-1)', 'LEFT("hello",2.9)', 'LEFT("😀x",2)', 'RIGHT("hello")', 'RIGHT("hello",3)', 'RIGHT("hello",0)',
  'RIGHT("hello",0.5)', 'RIGHT("hello",99)', 'RIGHT(1/0,0)', 'RIGHT("hello",1.9)', 'MID("hello",2,3)', 'MID("hello",1,99)', 'MID("hello",6,1)', 'MID("hello",0,1)',
  'MID("hello",2,-1)', 'MID("hello",1.9,2.9)', 'MID("hello",99,1)', 'REPT("ab",3)', 'REPT("ab",0)', 'REPT("ab",-1)', 'REPT("ab",2.9)', 'EXACT("a","A")', 'EXACT("a","a")',
  'EXACT(1,"1")', 'SUBSTITUTE("a-b-c","-","+")', 'SUBSTITUTE("a-b-c","-","+",2)', 'SUBSTITUTE("a-b-c","-","+",3)', 'SUBSTITUTE("a-b-c","-","+",0)',
  'SUBSTITUTE("a-b-c","","+")', 'SUBSTITUTE("aaa","aa","b")', 'SUBSTITUTE("a-b-c","-","+",1.5)', 'SUBSTITUTE("abc","b","x",)', 'SUBSTITUTE("a-b","-","")',
  'REPLACE("abcdef",2,3,"X")', 'REPLACE("abcdef",1,0,"X")', 'REPLACE("abcdef",10,2,"X")', 'REPLACE("abcdef",0,2,"X")', 'REPLACE("abcdef",2,-1,"X")',
  'REPLACE("abcdef",2.5,1.5,"X")', 'FIND("l","hello")', 'FIND("l","hello",4)', 'FIND("z","hello")', 'FIND("","hello")', 'FIND("L","hello")', 'FIND("o","hello",0)',
  'FIND("h","hello",99)', 'FIND("",  "hello",99)', 'SEARCH("L","hello")', 'SEARCH("l?o","hello")', 'SEARCH("h*o","hello")', 'SEARCH("z","hello")',
  'SEARCH("~*","a*b")', 'SEARCH("o","hello world",6)', 'SEARCH("","abc")', 'SEARCH("b","abc",0)', 'SEARCH("*","abc")', 'SEARCH("c*","abc",2)', 'SEARCH("É","café")',
  'VALUE("12")', 'VALUE("1,234.5")', 'VALUE("abc")', 'VALUE("50%")', 'VALUE(TRUE)', 'VALUE("")', 'VALUE(" 1e3 ")', 'T("x")', 'T(1)', 'T(C6)', 'N(5)', 'N("x")', 'N(TRUE)',
  'N(FALSE)', 'N(C6)', 'N(A5000)', 'TEXT("abc","0.00")', 'TEXT("abc","@@")', 'TEXT("abc","0;0;0;\"<\"@\">\"")', 'TEXT(TRUE,"0")', 'TEXT(C6,"0")', 'TEXT(A5000,"0.0")',
  'TEXT(1234.5,"")', 'TEXT(-5,"0.00;(0.00)")', 'TEXT(0,"0.00;(0.00);\"nil\"")', 'TEXT(45292.75,"dddd, mmmm d, yyyy")', 'TEXT(0.75,"h:mm AM/PM")', 'TEXT(-1,"yyyy")',
]

const LOOKUP = [
  'ROW()', 'COLUMN()', 'ROW(A5)', 'ROW(A5:A7)', 'COLUMN(C1:D2)', 'ROWS(A1:C10)', 'COLUMNS(A1:C10)', 'ROWS(5)', 'ROWS(A:A)', 'COLUMNS(A:C)', 'ROWS({1,2;3,4;5,6})',
  'INDEX(A1:C10,2,2)', 'INDEX(A1:A10,3)', 'INDEX(E1:E5,6)', 'INDEX(A1:C1,2)', 'INDEX(A1:C10,0,1)', 'SUM(INDEX(A1:C10,0,1))', 'CONCAT(INDEX(A1:C5,2,0))',
  'INDEX(A1:C10,11,1)', 'INDEX(A1:C10,-1,1)', 'INDEX(A1:C10,1.5,1)', 'INDEX({1,2;3,4},2,1)', 'INDEX({1,2;3,4},2)', 'INDEX(5,1,1)', 'INDEX(A1:C10,,2)',
  'INDEX(A1:C10,2,)', 'ROWS(INDEX(A1:C10,0,2))', 'COLUMNS(INDEX(A1:C10,2,0))', 'MATCH(3,A1:A10,0)', 'MATCH("banana",B1:B10,0)', 'MATCH("b*",B1:B10,0)',
  'MATCH(25,E1:E5)', 'MATCH(25,E1:E5,1)', 'MATCH(25,E1:E5,-1)', 'MATCH(5,E1:E5,1)', 'MATCH("d",F1:F5,1)', 'MATCH("zzz",B1:B10,0)', 'MATCH(C6,A1:A10,0)',
  'MATCH(30,E1:E5,0)', 'MATCH("APPLE",B1:B10,0)', 'MATCH(TRUE,C1:C10,0)', 'MATCH(A5000,A1:A10,0)', 'MATCH(2,A1:C1,0)', 'MATCH("12",B1:B10,0)', 'MATCH(12,B1:B10,0)',
  'VLOOKUP("banana",B1:C10,2,FALSE)', 'VLOOKUP(2.5,A1:C10,3)', 'VLOOKUP("zzz",B1:C10,2,FALSE)', 'VLOOKUP(25,E1:F5,2)', 'VLOOKUP(25,E1:F5,2,TRUE)',
  'VLOOKUP(5,E1:F5,2)', 'VLOOKUP(30,E1:F5,3)', 'VLOOKUP(30,E1:F5,0)', 'VLOOKUP(30,E1:F5,1.5,FALSE)', 'VLOOKUP("ch*",B1:C10,1,FALSE)', 'VLOOKUP(30,E:F,2,FALSE)',
  'HLOOKUP(1,A1:C3,2,FALSE)', 'HLOOKUP("apple",A1:C3,3,FALSE)', 'HLOOKUP(1,A1:C3,4,FALSE)', 'XLOOKUP("banana",B1:B10,A1:A10)', 'XLOOKUP("kiwi",B1:B10,A1:A10,"none")',
  'XLOOKUP("kiwi",B1:B10,A1:A10)', 'XLOOKUP(25,E1:E5,F1:F5,,-1)', 'XLOOKUP(25,E1:E5,F1:F5,,1)', 'XLOOKUP(5,E1:E5,F1:F5,"low",-1)', 'XLOOKUP(99,E1:E5,F1:F5,"hi",1)',
  'XLOOKUP(30,E1:E5,F1:F5,"x",0)', 'XLOOKUP(2,A1:C1,A2:C2)', '_xlfn.XLOOKUP("date",B1:B10,D1:D10)', 'SUM(XLOOKUP("zz",B1:B10,A1:A10,E1:E5))',
]

const DATE_FNS = [
  'DATE(2024,1,31)', 'DATE(2024,13,1)', 'DATE(2024,0,0)', 'DATE(99,1,1)', 'DATE(1900,1,1)', 'DATE(1900,3,1)', 'DATE(1900,2,29)', 'DATE(2024,2,30)', 'DATE(-1,1,1)',
  'DATE(10000,1,1)', 'DATE(2024,1.9,1.9)', 'DATE(2024,-11,15)', 'DATE(2024,1,-400)', 'DATE(1e9,1,1)', 'DATE(1e9,1,1)+1', 'TIME(12,0,0)', 'TIME(25,30,15)', 'TIME(-1,0,0)',
  'YEAR(-1)', 'YEAR("x")', 'DAYS(D2,D1)', 'DAYS(45000.9,44000.1)', 'EDATE(DATE(2024,1,31),1)', 'EDATE(D1,-13)', 'EDATE(D3,1)', 'EDATE(D1,1.9)', 'EDATE(D8,120)',
  'EOMONTH(DATE(2024,1,15),0)', 'EOMONTH(D1,-1)', 'EOMONTH(D1,12)', 'EOMONTH(D3,0)', 'EOMONTH(D5,-0.5)', 'DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"Y")',
  'DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"M")', 'DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"D")', 'DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"ym")',
  'DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"MD")', 'DATEDIF(D2,D1,"D")', 'DATEDIF(D5,D10,"Y")', 'HOUR(0.999999999)', 'SECOND(0.9999999)', 'DAY(60.99999999)',
  ...DATES.flatMap((_, i) => ['YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND', 'WEEKDAY'].map((f) => `${f}(D${i + 1})`)),
  ...DATES.flatMap((_, i) => [`WEEKDAY(D${i + 1},2)`, `WEEKDAY(D${i + 1},3)`, `EDATE(D${i + 1},5)`, `EOMONTH(D${i + 1},-3)`]),
]

const INFO = [
  'ISBLANK(A5000)', 'ISBLANK(A1)', 'ISBLANK("")', 'ISBLANK()', 'ISNUMBER(1)', 'ISNUMBER("1")', 'ISNUMBER(A1:A3)', 'ISTEXT("a")', 'ISTEXT(1)', 'ISNONTEXT(1)',
  'ISNONTEXT("a")', 'ISLOGICAL(TRUE)', 'ISLOGICAL(1)', 'ISERROR(1/0)', 'ISERROR(1)', 'ISERROR(C6)', 'ISERR(C6)', 'ISERR(1/0)', 'ISNA(C6)', 'ISNA(1/0)', 'ISNA(NA())',
  'ISNUMBER(1/0)', 'NA()', 'NA(1)', 'ISERROR()', 'ISERROR(NOPE())', 'ISTEXT(C6)', 'ISBLANK(C5)', 'ISNUMBER(C4:C10)',
]

const NAMES_AND_SHEETS = [
  'rate*100', 'total', 'RATE+1', 'nosuch', 'loop', 'broken', 'local', 'IFERROR(loop,"cyc")', "'My Data'!A1+1", "SUM('My Data'!A1:A5)", "SUM('my data'!A:A)",
  "SUM('My Data'!1:1)", 'Nope!A1', 'SUM(Nope!A1:A2)', "'My Data'!B1&\"!\"", "COUNTA('My Data'!1:2)", 'Data!A1+DATA!A2', "'Data'!$A$1:$A$3", 'SUM(Data!A:A,rate)',
  "VLOOKUP(25,'My Data'!A1:B5,1)", "'My Data'!#REF!", "IFERROR('My Data'!#REF!,1)",
]

const SYNTAX = [
  '1+', '((1)', '1 2', 'SUM(1,', '@', 'A1:', "'x", '"abc', '#BAD!', '1,2', '{1,2', 'SUM', 'sum(1,2)', 'Sum (1,2)', 'A1 A2', '$A$1+A$2+$A3', 'LOG10(100)', 'ABC123+1',
  'XFE1', 'A1048577', 'A0', '$1', 'A$', '1e', '1e+', '1.', '.', '..1', '1..2', '()', '(,)', 'SUM(,)', 'SUM(,1)', '{}', '{1,}', '{1;2;3}', '-', '--', '1%2', 'TRUE', 'true',
  'TRUEX', 'TRUE()', '_xlfn.SUM(1)', '_xlfn._xlws.SUM(1)', '\\x', 'a.b', '🙂', 'Ünïcode', '1 + 2', '\t1\n+2 ', 'A1:B2:C3', 'A:A:A', '1:1:1', '$A:$B', 'AAAA1', 'A12345678',
  '"a""b"', '""""', '#n/a', '#N/A!', '#NULL!', '#NUM!', '#NAME?', '#VALUE!', '#CYCLE!', '#SPILL!', '#ERROR!', 'SUM(1 2)', 'SUM(1;2)', '1=', '=1', '<1', '1<>', '&"a"', 'a!b',
  "'a'b", "''!A1", 'A1!A1', '1!A1', '(((((((((((((((((((((1)))))))))))))))))))))',
]

// Every function with no arguments, one number, three numbers, a range and a string: arity and coercion edges.
const VOLATILE = new Set(['RAND', 'NOW', 'TODAY'])
const FUNCTION_NAMES = (
  'SUM PRODUCT AVERAGE MIN MAX COUNT COUNTA COUNTBLANK MEDIAN STDEV STDEVP VAR VARP STDEV.S STDEV.P VAR.S VAR.P LARGE SMALL SUMPRODUCT ABS SIGN SQRT POWER EXP LN ' +
  'LOG10 LOG PI INT TRUNC ROUND ROUNDUP ROUNDDOWN MOD FLOOR CEILING RAND RANDBETWEEN SUMIF COUNTIF AVERAGEIF SUMIFS COUNTIFS AVERAGEIFS MAXIFS MINIFS IF IFS IFERROR ' +
  'IFNA SWITCH CHOOSE AND OR XOR NOT TRUE FALSE CONCAT CONCATENATE TEXTJOIN LEN UPPER LOWER PROPER TRIM LEFT RIGHT MID REPT EXACT SUBSTITUTE REPLACE FIND SEARCH VALUE ' +
  'TEXT T N ROW COLUMN ROWS COLUMNS INDEX MATCH VLOOKUP HLOOKUP XLOOKUP NOW TODAY DATE TIME YEAR MONTH DAY HOUR MINUTE SECOND WEEKDAY DAYS EDATE EOMONTH DATEDIF ' +
  'ISBLANK ISNUMBER ISTEXT ISNONTEXT ISLOGICAL ISERROR ISERR ISNA NA ' +
  'ARRAYFORMULA SEQUENCE TRANSPOSE FILTER SORT UNIQUE COUNTUNIQUE ' +
  'SIN COS TAN ATAN SINH COSH TANH RADIANS DEGREES ASIN ACOS ATAN2 QUOTIENT GCD LCM FACT COMBIN MROUND EVEN ODD SUMSQ ISEVEN ISODD ' +
  'MODE MODE.SNGL RANK RANK.EQ PERCENTILE PERCENTILE.INC QUARTILE QUARTILE.INC AVEDEV GEOMEAN CHAR CODE UNICHAR UNICODE CLEAN JOIN SPLIT ' +
  'WEEKNUM ISOWEEKNUM NETWORKDAYS WORKDAY PMT FV PV NPV SUBTOTAL'
).split(' ')
const ARITY = FUNCTION_NAMES.filter((f) => !VOLATILE.has(f) && f !== 'RANDBETWEEN').flatMap((f) => [
  `${f}()`, `${f}(1)`, `${f}(1,2,3)`, `${f}(A1:C10)`, `${f}("x")`, `${f}(2,A1:B10)`, `${f}(C6)`, `${f}(E1:E5,3,1,2)`, `${f}(,)`,
])

// TEXT across a grid of values and format codes.
const FORMAT_VALUES = ['0', '1', '-1', '1234.5678', '-1234.5678', '0.5', '0.005', '1.005', '1e-7', '123456789012', '45292.75', '0.999999', '1e21', '2.5', '-0.4', '59.5', '1234567.891']
const FORMAT_CODES = [
  'General', '0', '0.00', '#,##0', '#,##0.00', '0%', '0.0%', '0.00E+00', '#.##', '000.0', '$#,##0.00;($#,##0.00)', '0;-0;"zero"', '#,##0,', '0.0,,"M"', 'yyyy-mm-dd',
  'd-mmm-yy h:mm AM/PM', '[h]:mm:ss', 'hh:mm:ss', 'mmmm d, yyyy', 'ddd dddd', 'm/d/yy', '"x"0"y"', '0.###', '?.??', '# ?/?', '@', '[Red]0.0', '[$€-407]#,##0.00', '0_);(0)',
  '##0.0E+0', 'mm:ss', 'yy mmmmm', '0.00;[Red]-0.00;"-";@', 'h:mm:ss a/p', '[m]:ss', '[s]', 'yyyy\\-mm', '0.0000000000', '#', '.00', '0.', '00.00%', '0E+0', 'd/m/yyyy h', 'GENERAL', '0*-',
]
// Known defect in the TypeScript engine, left out because it cannot be matched: a serial beyond
// JavaScript's Date range with a month- or day-name format throws out of recalc() instead of
// yielding an error value (numfmt.ts indexes MONTHS/DAYS with NaN).
const crashesTs = (v: string, code: string) => Number(v) > 1e8 && /mmm|ddd/i.test(code)
const FORMATS = FORMAT_VALUES.flatMap((v) => FORMAT_CODES.filter((code) => !crashesTs(v, code)).map((code) => `TEXT(${v},"${code.replace(/"/g, '""')}")`))

// Formulas whose result is an array. In the corpus each sits in one cell of a column, so those that
// reach downwards run into the next formula and must both say #SPILL!; those that reach sideways fill in.
const ARRAYS = [
  'SEQUENCE(1,4)', 'SEQUENCE(3)', 'SEQUENCE(2,2,0.1,0.1)', 'SEQUENCE(1,3,5,-2)', 'SEQUENCE(1,1)', 'SEQUENCE(-1)', 'SEQUENCE(1,2000000)', 'SUM(SEQUENCE(10,10))',
  'TRANSPOSE(A1:A4)', 'TRANSPOSE(A1:C1)', 'TRANSPOSE({1,2;3,4})', 'SUM(TRANSPOSE(A1:C10))', 'INDEX(TRANSPOSE(A1:C10),2,3)',
  'FILTER(A1:C10,A1:A10>2)', 'FILTER(A1:A10,A1:A10>1E9)', 'FILTER(A1:A10,A1:A10>1E9,"none")', 'FILTER(A1:C1,{1,0,1})', 'FILTER(A1:C10,A1:A5)', 'COUNT(FILTER(A1:C10,B1:B10<>""))',
  'SUM(FILTER(A1:A10,ISNUMBER(A1:A10)))', 'FILTER(A1:A10,E1:E10)', 'ROWS(FILTER(A1:C10,A1:A10>=0))',
  'SORT(A1:A10)', 'SORT(A1:C10,2,-1)', 'SORT(A1:C10,2,FALSE)', 'SORT(E1:E10)', 'INDEX(SORT(A1:C10,3),1,1)', 'INDEX(SORT(E1:E10,1,-1),2)', 'SORT(A1:C10,4)', 'SORT(A1:C10,0)',
  'TEXTJOIN(",",TRUE,SORT(E1:E10))', 'TEXTJOIN(",",FALSE,SORT(A1:C10,2))', 'TEXTJOIN("|",TRUE,SORT({3,1,2}))', 'TEXTJOIN("|",TRUE,SORT({"b";"A";"c";1;TRUE;""}))',
  'UNIQUE(A1:A10)', 'ROWS(UNIQUE(A1:C10))', 'TEXTJOIN(",",FALSE,UNIQUE(E1:E10))', 'TEXTJOIN(",",TRUE,UNIQUE({"a";"A";"b";1;1;TRUE}))', 'COUNTUNIQUE(A1:C10)', 'COUNTUNIQUE(E1:E10,"x",1)',
  'ARRAYFORMULA(A1:C1)', 'ARRAYFORMULA(A1:A3)', 'SUM(ARRAYFORMULA(A1:C10*2))', 'ARRAYFORMULA(5)', 'A1:C1*2', '{1,2,3}+{10;20}', 'A1:A3&"x"', '-A1:C1', 'A1:C1%',
  'SUM(SORT(UNIQUE(FILTER(A1:A10,A1:A10>0))))', 'TEXTJOIN(",",TRUE,TRANSPOSE(SORT(UNIQUE(A1:A10),1,-1)))',
]

const MORE = [
  'SIN(1)', 'COS(1)', 'TAN(1)', 'SIN(PI())', 'COS(PI()/2)', 'ATAN(1)*4', 'ASIN(0.5)', 'ACOS(-1)', 'ASIN(2)', 'ATAN2(1,1)', 'ATAN2(0,0)', 'ATAN2(-1,0)', 'SINH(1)', 'COSH(1)', 'TANH(0.5)',
  'SINH(1000)', 'RADIANS(180)', 'DEGREES(PI())', 'SIN(A1)', 'COS(A1:A3)', 'TAN("x")',
  'QUOTIENT(7,2)', 'QUOTIENT(-7,2)', 'QUOTIENT(1,0)', 'GCD(12,18)', 'GCD(0,0)', 'GCD(7.9,14.2)', 'GCD(-1,2)', 'GCD(A1:A10)', 'LCM(4,6)', 'LCM(0,5)', 'LCM(3,5,7)', 'LCM(A1:C3)',
  'FACT(0)', 'FACT(5)', 'FACT(170)', 'FACT(171)', 'FACT(-1)', 'FACT(5.9)', 'COMBIN(5,2)', 'COMBIN(50,25)', 'COMBIN(5,6)', 'COMBIN(10,0)', 'COMBIN(1000000,2)', 'COMBIN(100,50.7)',
  'MROUND(10,3)', 'MROUND(-10,-3)', 'MROUND(10,-3)', 'MROUND(1.3,0.2)', 'MROUND(5,0)', 'MROUND(0,5)', 'MROUND(7.5,5)', 'EVEN(1)', 'EVEN(-1)', 'EVEN(2)', 'EVEN(0)', 'EVEN(2.1)', 'EVEN(-2.1)',
  'ODD(0)', 'ODD(1)', 'ODD(2)', 'ODD(-2)', 'ODD(1.5)', 'ODD(-3.2)', 'SUMSQ(1,2,3)', 'SUMSQ(A1:C10)', 'SUMSQ(1E200,1E200)', 'ISEVEN(4)', 'ISEVEN(-3)', 'ISEVEN(2.9)', 'ISODD(-3)', 'ISODD(4.9)', 'ISODD("x")',
  'MODE(1,2,2,1)', 'MODE(1,2,3)', 'MODE(A1:C10)', 'MODE({5,5,7,7,7})', 'MODE.SNGL(3,3)', 'RANK(3,{1,2,3,4})', 'RANK(3,{1,2,3,4},1)', 'RANK(9,{1,2,3})', 'RANK(2,{2,2,1})', 'RANK(A1,A1:A10)', 'RANK.EQ(A2,A1:A10,1)',
  'PERCENTILE({1,2,3,4},0.5)', 'PERCENTILE({1,2,3,4},0)', 'PERCENTILE({1,2,3,4},1)', 'PERCENTILE({1,2,3,4},1.1)', 'PERCENTILE(A1:C10,0.9)', 'PERCENTILE(E1:E5,0.5)', 'PERCENTILE.INC({10,20},0.25)',
  'QUARTILE({1,2,3,4,5},1)', 'QUARTILE({1,2,3,4,5},0)', 'QUARTILE({1,2,3,4,5},4)', 'QUARTILE({1,2,3,4,5},5)', 'QUARTILE(A1:C10,3)', 'QUARTILE.INC(A1:A10,2.9)',
  'AVEDEV(1,2,3,4)', 'AVEDEV(A1:C10)', 'AVEDEV(E1:E5)', 'GEOMEAN(1,2,4)', 'GEOMEAN(0,1)', 'GEOMEAN(A1:C10)', 'GEOMEAN(2,8)',
  'CHAR(65)', 'CHAR(255)', 'CHAR(0)', 'CHAR(256)', 'CHAR(65.9)', 'CODE("A")', 'CODE("")', 'CODE("€")', 'CODE(123)', 'UNICHAR(8364)', 'UNICHAR(128512)', 'UNICHAR(55296)', 'UNICHAR(0)', 'UNICHAR(1114112)',
  'UNICODE("€")', 'UNICODE("")', 'UNICODE(UNICHAR(128512))', 'LEN(UNICHAR(128512))', 'CLEAN("a"&CHAR(9)&"b"&CHAR(10))', 'CLEAN(123)', 'JOIN("-",1,2,3)', 'JOIN(",",A1:C2)', 'JOIN("",{"a","b"},"c")', 'JOIN("-",E1:E5)',
  'TEXTJOIN("|",FALSE,SPLIT("a,b,,c",","))', 'TEXTJOIN("|",FALSE,SPLIT("a,b,,c",",",TRUE,FALSE))', 'TEXTJOIN("|",FALSE,SPLIT("a, b;c",", ;"))', 'TEXTJOIN("|",FALSE,SPLIT("a, b;c",", ",FALSE))',
  'SUM(SPLIT("1,2,3.5",","))', 'SPLIT("",",")', 'SPLIT("abc","")', 'SPLIT("1 2 3"," ")', 'COLUMNS(SPLIT("a b c"," "))', 'INDEX(SPLIT("x-y-z","-"),1,2)', 'SPLIT("50%;$1,200",";")',
  'WEEKNUM(45292)', 'WEEKNUM(45292,2)', 'WEEKNUM(45657)', 'WEEKNUM(45657,2)', 'WEEKNUM(1)', 'WEEKNUM(45292,3)', 'WEEKNUM(DATE(2026,11,30))', 'WEEKNUM(DATE(2023,1,1),2)',
  'ISOWEEKNUM(45292)', 'ISOWEEKNUM(DATE(2021,1,3))', 'ISOWEEKNUM(DATE(2020,12,31))', 'ISOWEEKNUM(DATE(2026,11,30))', 'ISOWEEKNUM(DATE(2024,12,30))', 'ISOWEEKNUM(5)', 'ISOWEEKNUM(1)',
  'NETWORKDAYS(DATE(2026,11,2),DATE(2026,11,30))', 'NETWORKDAYS(DATE(2026,11,30),DATE(2026,11,2))', 'NETWORKDAYS(45292,45292)', 'NETWORKDAYS(45297,45298)', 'NETWORKDAYS(45292,45322,{45293,45294,45300})',
  'NETWORKDAYS(45292,45322,45293)', 'NETWORKDAYS(45292,45322,"x")', 'NETWORKDAYS(1,400)', 'WORKDAY(45292,10)', 'WORKDAY(45292,-10)', 'WORKDAY(45292,0)', 'WORKDAY(45296,1)', 'WORKDAY(45292,10,{45293,45294})',
  'WORKDAY(45292,2000000)', 'WORKDAY(5,-10)', 'WORKDAY(45292,5.9)',
  'PMT(0.05/12,360,200000)', 'PMT(0,10,1000)', 'PMT(0.1,0,1000)', 'PMT(0.05/12,360,200000,0,1)', 'PMT(0.05,10,1000,500)', 'FV(0.05,10,-100)', 'FV(0,10,-100,-50)', 'FV(0.05,10,-100,-1000,1)',
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 101, 103, 109, 0, 12, 100, 112].flatMap((c) => [`SUBTOTAL(${c},A1:C10)`, `SUBTOTAL(${c},E1:E10)`, `SUBTOTAL(${c},A1:A3,5,B2)`, `SUBTOTAL(${c},{1,2,3})`]),
  'PV(0.05,10,-100)', 'PV(0,10,-100)', 'PV(0.05,10,-100,1000,1)', 'NPV(0.1,-1000,300,400,500)', 'NPV(-1,1,2)', 'NPV(0.1,A1:A10)', 'NPV(0,1,2,3)', 'PMT(-1,10,1000)', 'FV(-1,10,5)',
]

const CORPUS = [...OPERATORS, ...MATH, ...CONDITIONAL, ...LOGICAL, ...TEXT_FNS, ...LOOKUP, ...DATE_FNS, ...INFO, ...NAMES_AND_SHEETS, ...SYNTAX, ...ARITY, ...FORMATS, ...ARRAYS, ...MORE]

function evaluateCorpus(make: () => CalcEngine, date1904 = false): { cells: Scalar[]; filled: Scalar[]; oneOff: Scalar[] } {
  const e = make()
  fixture(e)
  e.date1904 = date1904
  CORPUS.forEach((f, i) => e.setCell('d', i, FORMULA_COL, { formula: f }))
  e.recalc()
  return {
    cells: CORPUS.map((_, i) => e.getValue('d', i, FORMULA_COL)),
    // What array formulas filled in to the right of the formula column.
    filled: CORPUS.flatMap((_, i) => [1, 2, 3, 4].map((dc) => e.getValue('d', i, FORMULA_COL + dc))),
    // The same formulas through evaluate(), from a fixed position.
    oneOff: CORPUS.map((f) => e.evaluate('d', f, 2, 40)),
  }
}

describe('TypeScript and WebAssembly engines agree', () => {
  it(`on a corpus of ${CORPUS.length} formulas`, () => {
    expect(CORPUS.length).toBeGreaterThan(400)
    const ts = evaluateCorpus(makeTs)
    const wasm = evaluateCorpus(makeWasm)
    const diffs: string[] = []
    CORPUS.forEach((f, i) => {
      if (!same(ts.cells[i]!, wasm.cells[i]!)) diffs.push(`=${f}   ts ${show(ts.cells[i]!)}   wasm ${show(wasm.cells[i]!)}`)
      if (!same(ts.oneOff[i]!, wasm.oneOff[i]!)) diffs.push(`evaluate ${f}   ts ${show(ts.oneOff[i]!)}   wasm ${show(wasm.oneOff[i]!)}`)
    })
    ts.filled.forEach((v, i) => {
      if (!same(v, wasm.filled[i]!)) diffs.push(`filled by =${CORPUS[Math.floor(i / 4)]} at +${(i % 4) + 1}   ts ${show(v)}   wasm ${show(wasm.filled[i]!)}`)
    })
    expect(diffs).toEqual([])
    // Arrays that reach sideways must really have filled something in.
    expect(ts.filled.filter((v) => v !== null).length).toBeGreaterThan(20)
    // The corpus must exercise real results, not only errors.
    expect(ts.cells.filter((v) => !isError(v)).length).toBeGreaterThan(CORPUS.length / 2)
  })

  it('in the 1904 date system', () => {
    const ts = evaluateCorpus(makeTs, true)
    const wasm = evaluateCorpus(makeWasm, true)
    const diffs = CORPUS.filter((_, i) => !same(ts.cells[i]!, wasm.cells[i]!)).map((f) => `=${f}`)
    expect(diffs).toEqual([])
  })

  it('through a random sequence of edits', () => {
    const ts = makeTs()
    const wasm = makeWasm()
    let seed = 20240131
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      return seed % n
    }
    const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!
    const ROWS = 9
    const COLS = 6
    const sheets = new Map<string, string>() // id -> name
    const sheetNames = ['Alpha', 'Beta', 'Gamma Ray', 'alpha', 'Delta']
    let nextId = 0
    const both = (fn: (e: CalcEngine) => void) => {
      fn(ts)
      fn(wasm)
    }
    const addSheet = () => {
      const id = `s${nextId++}`
      const name = pick(sheetNames)
      sheets.set(id, name)
      both((e) => e.setSheet(id, name))
    }
    addSheet()
    addSheet()
    const cellRef = () => `${rnd(2) ? '$' : ''}${'ABCDEF'[rnd(COLS)]}${rnd(2) ? '$' : ''}${rnd(ROWS) + 1}`
    const qualified = (ref: string) => {
      if (rnd(3) > 0) return ref
      const name = pick(sheetNames)
      return `${/\s/.test(name) ? `'${name}'` : name}!${ref}`
    }
    const range = () => qualified(`${cellRef()}:${cellRef()}`)
    const ref = () => qualified(cellRef())
    const templates: (() => string)[] = [
      () => `${ref()}+${ref()}`,
      () => `SUM(${range()})`,
      () => `${ref()}*2-${rnd(10)}`,
      () => `IF(${ref()}>${rnd(20)},${ref()},"low")`,
      () => `COUNTIF(${range()},">${rnd(10)}")`,
      () => `AVERAGE(${range()},${ref()})`,
      () => `${ref()}&"-"&${ref()}`,
      () => `IFERROR(VLOOKUP(${rnd(30)},${range()},1),"none")`,
      () => `MAX(${range()})+nm${rnd(3)}`,
      () => `SUMPRODUCT((${qualified('A1:A9')}>${rnd(5)})*${qualified('B1:B9')})`,
      () => `TEXT(${ref()},"0.00")`,
      () => `ROUND(${ref()}/${ref()},3)`,
      () => `SUM(${qualified('A:A')})+ROW()`,
      () => `CONCAT(${range()})`,
      () => `${cellRef()}`,
      () => `1+`,
    ]
    const snapshot = (e: CalcEngine) => {
      const out: string[] = []
      for (const id of sheets.keys()) for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) out.push(`${id}!${r},${c}=${show(e.getValue(id, r, c))}`)
      return out
    }
    const changedSet = (cs: { sheet: string; row: number; col: number }[]) => [...new Set(cs.map((c) => `${c.sheet}!${c.row},${c.col}`))].sort()

    for (let step = 0; step < 1500; step++) {
      const ids = [...sheets.keys()]
      const id = pick(ids)
      const row = rnd(ROWS)
      const col = rnd(COLS)
      const set = (input: CellInput | null) => both((e) => e.setCell(id, row, col, input))
      const edits = 1 + rnd(3)
      for (let k = 0; k < edits; k++) {
        switch (rnd(16)) {
          case 0:
          case 1:
          case 2:
            set({ value: rnd(50) / (rnd(4) + 1) })
            break
          case 3:
            set({ value: pick(['a', 'b', '12', '', 'x y']) })
            break
          case 4:
            set(null)
            break
          case 5:
            set({ value: rnd(2) === 0 })
            break
          case 6: {
            const name = `nm${rnd(3)}`
            const formula = rnd(4) === 0 ? null : pick([ref(), `SUM(${range()})`, `${rnd(9)}`, `nm${rnd(3)}+1`])
            both((e) => e.setName(name, formula))
            break
          }
          case 7:
            if (rnd(4) === 0) {
              const name = pick(sheetNames)
              sheets.set(id, name)
              both((e) => e.setSheet(id, name))
            }
            break
          case 8:
            if (rnd(6) === 0 && sheets.size < 5) addSheet()
            break
          case 9:
            if (rnd(8) === 0 && sheets.size > 1) {
              sheets.delete(id)
              both((e) => e.removeSheet(id))
              k = edits // this sheet is gone; end the batch
            }
            break
          case 10:
            if (rnd(12) === 0) both((e) => e.clearSheet(id))
            break
          default:
            set({ formula: pick(templates)() })
        }
      }
      const a = changedSet(ts.recalc())
      const b = changedSet(wasm.recalc())
      expect(b, `changed cells at step ${step}`).toEqual(a)
      const sa = snapshot(ts)
      const sb = snapshot(wasm)
      if (sa.join('|') !== sb.join('|')) {
        const i = sa.findIndex((x, n) => x !== sb[n])
        throw new Error(`step ${step}: ts ${sa[i]} but wasm ${sb[i]}`)
      }
    }
  })
})
