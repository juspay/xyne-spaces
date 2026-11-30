// Side-by-side benchmark of the two CalcEngine implementations, through the interface
// (so the cost of crossing into WebAssembly is included).
// Run from sheets/:  npx vite-node packages/engine-wasm/test/bench.mjs
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Engine } from '../../engine/src/index.ts'
import { instantiateWasmEngineSync } from '../src/index.ts'

const makeWasm = instantiateWasmEngineSync(readFileSync(fileURLToPath(new URL('../pkg/xyne_sheets_engine.wasm', import.meta.url))))
const ENGINES = { ts: () => new Engine(), wasm: () => makeWasm() }

const ms = (fn) => {
  const t = performance.now()
  fn()
  return performance.now() - t
}

/** Each workload returns [label, milliseconds] rows; it runs once per engine. */
function workloads(make) {
  const rows = []
  const N = 200_000
  {
    const e = make()
    e.setSheet('s', 'S')
    const load = ms(() => {
      for (let r = 0; r < N; r++) {
        e.setCell('s', r, 0, { value: r })
        e.setCell('s', r, 1, { formula: `A${r + 1}*2+IF(MOD(A${r + 1},2)=0,1,0)` })
      }
    })
    const first = ms(() => e.recalc())
    rows.push(['load 200k numbers + 200k formulas, then first recalc', load + first])
    e.setCell('s', 0, 2, { formula: `SUM(B1:B${N})` })
    e.setCell('s', 1, 2, { formula: `SUMIF(A1:A${N},">100000",B1:B${N})` })
    e.setCell('s', 2, 2, { formula: `VLOOKUP(150000,A1:B${N},2,FALSE)` })
    rows.push(['add SUM + SUMIF + VLOOKUP over 200k rows, recalc', ms(() => e.recalc())])
    e.setCell('s', 5, 0, { value: 99 })
    rows.push(['edit one input (1 formula + 3 aggregates over 200k rows)', ms(() => e.recalc())])
    for (let r = 0; r < N; r++) e.setCell('s', r, 0, { value: r + 1 })
    rows.push(['change all 200k inputs, recalc', ms(() => e.recalc())])
    let sum = 0
    rows.push(['read 400k values (getValue)', ms(() => {
      for (let r = 0; r < N; r++) sum += e.getValue('s', r, 0) + e.getValue('s', r, 1)
    })])
    if (sum === 0) throw new Error('unexpected')
    e.dispose?.()
  }
  {
    const e = make()
    e.setSheet('s', 'S')
    e.setCell('s', 0, 0, { value: 1 })
    for (let r = 1; r < 100_000; r++) e.setCell('s', r, 0, { formula: `A${r}+1` })
    e.recalc()
    e.setCell('s', 0, 0, { value: 2 })
    rows.push(['edit head of a 100k-long dependency chain', ms(() => e.recalc())])
    if (e.getValue('s', 99_999, 0) !== 100_001) throw new Error('wrong chain result')
    e.dispose?.()
  }
  {
    const e = make()
    e.setSheet('s', 'S')
    for (let r = 0; r < 20_000; r++) {
      e.setCell('s', r, 0, { value: r % 97 })
      e.setCell('s', r, 1, { formula: `SUM(A$1:A${r + 1})` })
    }
    rows.push(['20k running sums SUM(A$1:An), load + recalc', ms(() => e.recalc())])
    e.setCell('s', 0, 0, { value: 5 })
    rows.push(['edit the first input under 20k running sums', ms(() => e.recalc())])
    e.dispose?.()
  }
  {
    const e = make()
    e.setSheet('s', 'S')
    const M = 250_000
    const load = ms(() => {
      for (let r = 0; r < M; r++) {
        e.setCell('s', r, 0, { value: r * 1.5 })
        e.setCell('s', r, 1, { formula: `A${r + 1}*2` })
        e.setCell('s', r, 2, { formula: `B${r + 1}+A${r + 1}` })
        e.setCell('s', r, 3, { formula: `IF(C${r + 1}>1000,C${r + 1}-B${r + 1},0)` })
        e.setCell('s', r, 4, { formula: `ROUND(D${r + 1}/3,2)&"x"` })
      }
    })
    const recalc = ms(() => e.recalc())
    // The WebAssembly engine only buffers edits in setCell and parses them at the next recalc,
    // so the two phases are comparable only as a sum.
    rows.push(['load 1,000,000 formulas + 250k numbers, first recalc', load + recalc])
    for (let r = 0; r < M; r++) e.setCell('s', r, 0, { value: r * 2.5 })
    rows.push(['change all 250k inputs: recalc 1,000,000 formulas', ms(() => e.recalc())])
    e.setCell('s', 10, 0, { value: 7 })
    rows.push(['edit one input in the 1M-formula sheet', ms(() => e.recalc())])
    e.dispose?.()
  }
  return rows
}

// Warm up both engines so the JIT has seen the code paths.
for (const make of Object.values(ENGINES)) {
  const e = make()
  e.setSheet('s', 'S')
  for (let r = 0; r < 20_000; r++) e.setCell('s', r, 0, { formula: `${r}*2+IF(MOD(${r},2)=0,1,0)` })
  e.recalc()
}

const ts = workloads(ENGINES.ts)
const wasm = workloads(ENGINES.wasm)
const f = (n) => n.toFixed(1).padStart(9)
console.log(`${'workload'.padEnd(58)}${'TS ms'.padStart(9)}${'WASM ms'.padStart(9)}   TS/WASM`)
ts.forEach(([label, t], i) => {
  const w = wasm[i][1]
  console.log(`${label.padEnd(58)}${f(t)}${f(w)}   ${(t / w).toFixed(2)}x`)
})
