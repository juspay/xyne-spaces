// Run: npx vite-node packages/engine/test/bench.mjs
import { Engine } from '../src/index.ts'
import { readXlsx, writeXlsx } from '../../xlsx/src/index.ts'

const time = (label, fn) => {
  const t = performance.now()
  const r = fn()
  console.log(label.padEnd(58), (performance.now() - t).toFixed(1).padStart(8), 'ms')
  return r
}
const N = 200_000
const e = new Engine()
e.setSheet('s', 'S')
time(`load ${N} numbers + ${N} formulas (parse + link)`, () => {
  for (let r = 0; r < N; r++) {
    e.setCell('s', r, 0, { value: r })
    e.setCell('s', r, 1, { formula: `A${r + 1}*2+IF(MOD(A${r + 1},2)=0,1,0)` })
  }
})
time('first full recalc', () => e.recalc())
e.setCell('s', 0, 2, { formula: `SUM(B1:B${N})` })
e.setCell('s', 1, 2, { formula: `SUMIF(A1:A${N},">100000",B1:B${N})` })
e.setCell('s', 2, 2, { formula: `VLOOKUP(150000,A1:B${N},2,FALSE)` })
time('add SUM + SUMIF + VLOOKUP over 200k rows', () => e.recalc())
e.setCell('s', 5, 0, { value: 99 })
time('edit one input (incremental: 1 formula + 3 aggregates)', () => e.recalc())
const chain = new Engine()
chain.setSheet('s', 'S')
chain.setCell('s', 0, 0, { value: 1 })
for (let r = 1; r < 100_000; r++) chain.setCell('s', r, 0, { formula: `A${r}+1` })
chain.recalc()
chain.setCell('s', 0, 0, { value: 2 })
time('edit head of a 100k-long dependency chain', () => chain.recalc())

const cells = []
for (let r = 0; r < 50_000; r++) for (let c = 0; c < 4; c++) cells.push(c === 3 ? { row: r, col: c, formula: `A${r + 1}+B${r + 1}`, value: 2 * r } : c === 2 ? { row: r, col: c, value: `text ${r % 500}` } : { row: r, col: c, value: r })
const bytes = time('write xlsx, 200k cells', () => writeXlsx({ sheets: [{ name: 'S', rowCount: 50_000, colCount: 4, cells }], styles: [] }))
console.log('  file size', (bytes.length / 1e6).toFixed(2), 'MB')
time('read xlsx, 200k cells', () => readXlsx(bytes))
