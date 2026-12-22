import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { CalcEngine } from '@xyne-sheets/core'
import { Engine } from '../src'
import { instantiateWasmEngineSync } from '../../engine-wasm/src/index'

/** Both implementations of CalcEngine, for tests that must hold for each. */
const makeWasm = instantiateWasmEngineSync(readFileSync(fileURLToPath(new URL('../../engine-wasm/pkg/xyne_sheets_engine.wasm', import.meta.url))))

export const ENGINES: [name: string, make: () => CalcEngine][] = [
  ['ts', () => new Engine()],
  ['wasm', () => makeWasm()],
]
