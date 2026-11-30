import { ERROR_CODES, MAX_COLS, isError, type CalcEngine, type CellAddress, type CellInput, type Scalar } from '@xyne-sheets/core'

/**
 * The Rust calculation engine (`crates/engine`), compiled to WebAssembly,
 * behind the same `CalcEngine` interface as the TypeScript engine.
 *
 * Crossing into WebAssembly costs far more than a function call, so nothing
 * crosses per cell:
 *   - edits are appended to a command buffer and applied in one call;
 *   - a recalculation returns every changed value in one buffer;
 *   - values are mirrored on the JavaScript side, so `getValue` (which the
 *     renderer calls for every visible cell on every frame) is a map lookup.
 */

interface Exports {
  memory: WebAssembly.Memory
  alloc(len: number): number
  dealloc(ptr: number, len: number): void
  engine_new(): number
  engine_free(handle: number): void
  engine_apply(handle: number, ptr: number, len: number): void
  engine_recalc(handle: number): number
  engine_evaluate(handle: number, ptr: number, len: number): number
}

// Command opcodes; keep in sync with crates/engine/src/lib.rs.
const OP_SET_SHEET = 1
const OP_REMOVE_SHEET = 2
const OP_CLEAR_SHEET = 3
const OP_SET_NAME = 4
const OP_REMOVE_NAME = 5
const OP_DATE1904 = 6
const OP_SELECT = 7
const OP_ROW_HIDDEN = 8
const OP_EMPTY = 10
const OP_NUM = 11
const OP_BOOL = 12
const OP_STR = 13
const OP_ERR = 14
const OP_FORMULA = 15

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** A growable little-endian byte buffer. */
class Writer {
  bytes = new Uint8Array(1 << 16)
  view = new DataView(this.bytes.buffer)
  len = 0

  private ensure(extra: number): void {
    if (this.len + extra <= this.bytes.length) return
    let size = this.bytes.length * 2
    while (size < this.len + extra) size *= 2
    const next = new Uint8Array(size)
    next.set(this.bytes.subarray(0, this.len))
    this.bytes = next
    this.view = new DataView(next.buffer)
  }
  u8(v: number): void {
    this.ensure(1)
    this.bytes[this.len++] = v
  }
  u32(v: number): void {
    this.ensure(4)
    this.view.setUint32(this.len, v, true)
    this.len += 4
  }
  /** Opcode followed by a cell position: the hot path, written with one capacity check. */
  cell(op: number, row: number, col: number): void {
    this.ensure(9)
    this.bytes[this.len] = op
    this.view.setUint32(this.len + 1, row, true)
    this.view.setUint32(this.len + 5, col, true)
    this.len += 9
  }
  f64(v: number): void {
    this.ensure(8)
    this.view.setFloat64(this.len, v, true)
    this.len += 8
  }
  str(s: string): void {
    const n = s.length
    this.ensure(4 + n * 3)
    const start = this.len + 4
    const bytes = this.bytes
    let i = 0
    // Formulas and most cell text are ASCII: copy code units directly.
    for (; i < n; i++) {
      const c = s.charCodeAt(i)
      if (c > 0x7f) break
      bytes[start + i] = c
    }
    let written = n
    if (i < n) written = encoder.encodeInto(s, bytes.subarray(start)).written
    this.view.setUint32(this.len, written, true)
    this.len = start + written
  }
}

export class WasmEngine implements CalcEngine {
  private readonly handle: number
  private readonly w = new Writer()
  /** Sheet id -> numeric handle used across the boundary. Handles are never reused. */
  private readonly handles = new Map<string, number>()
  private readonly ids: string[] = []
  /** Mirror of computed values per sheet, keyed by row * MAX_COLS + col. */
  private readonly values = new Map<string, Map<number, Scalar>>()
  /** The sheet that cell commands in the pending buffer currently address. */
  private selected = -1
  private is1904 = false
  private freed = false

  /** @internal Use the factories from `instantiateWasmEngine`. */
  constructor(private readonly x: Exports) {
    this.handle = x.engine_new()
  }

  /** Release the engine's memory inside the WebAssembly instance. */
  dispose(): void {
    if (!this.freed) this.x.engine_free(this.handle)
    this.freed = true
  }

  get date1904(): boolean {
    return this.is1904
  }
  set date1904(v: boolean) {
    if (v === this.is1904) return
    this.is1904 = v
    this.w.u8(OP_DATE1904)
    this.w.u8(v ? 1 : 0)
  }

  setSheet(id: string, name: string): void {
    let h = this.handles.get(id)
    if (h === undefined) {
      h = this.ids.length
      this.ids.push(id)
      this.handles.set(id, h)
      this.values.set(id, new Map())
    }
    this.w.u8(OP_SET_SHEET)
    this.w.u32(h)
    this.w.str(name)
  }

  removeSheet(id: string): void {
    const h = this.handles.get(id)
    if (h === undefined) return
    this.w.u8(OP_REMOVE_SHEET)
    this.w.u32(h)
    this.handles.delete(id)
    this.values.delete(id)
  }

  clearSheet(id: string): void {
    const h = this.handles.get(id)
    if (h === undefined) return
    this.w.u8(OP_CLEAR_SHEET)
    this.w.u32(h)
    this.values.get(id)!.clear()
  }

  hasSheet(id: string): boolean {
    return this.handles.has(id)
  }

  setName(name: string, formula: string | null): void {
    this.w.u8(formula === null ? OP_REMOVE_NAME : OP_SET_NAME)
    this.w.str(name)
    if (formula !== null) this.w.str(formula)
  }

  setCell(sheetId: string, row: number, col: number, input: CellInput | null): void {
    const h = this.handles.get(sheetId)
    if (h === undefined) throw new Error(`Unknown sheet ${sheetId}`)
    const w = this.w
    if (h !== this.selected) {
      w.u8(OP_SELECT)
      w.u32(h)
      this.selected = h
    }
    if (input !== null && input.formula !== undefined) {
      // The mirror keeps the previous value until the next recalc, as the TypeScript engine does.
      w.cell(OP_FORMULA, row, col)
      w.str(input.formula)
      return
    }
    const mirror = this.values.get(sheetId)!
    const k = row * MAX_COLS + col
    const v = input === null ? null : (input.value ?? null)
    if (v === null) {
      w.cell(OP_EMPTY, row, col)
      mirror.delete(k)
      return
    }
    if (typeof v === 'number') {
      w.cell(OP_NUM, row, col)
      w.f64(v)
    } else if (typeof v === 'string') {
      w.cell(OP_STR, row, col)
      w.str(v)
    } else if (typeof v === 'boolean') {
      w.cell(OP_BOOL, row, col)
      w.u8(v ? 1 : 0)
    } else {
      const code = ERROR_CODES.indexOf(v.error)
      w.cell(OP_ERR, row, col)
      w.u8(code < 0 ? ERROR_CODES.length - 1 : code)
    }
    mirror.set(k, v)
  }

  setRowHidden(sheetId: string, row: number, layer: 0 | 1, hidden: boolean): void {
    const h = this.handles.get(sheetId)
    if (h === undefined) return
    const w = this.w
    if (h !== this.selected) {
      w.u8(OP_SELECT)
      w.u32(h)
      this.selected = h
    }
    w.u8(OP_ROW_HIDDEN)
    w.u32(row)
    w.u8(layer)
    w.u8(hidden ? 1 : 0)
  }

  getValue(sheetId: string, row: number, col: number): Scalar {
    const v = this.values.get(sheetId)?.get(row * MAX_COLS + col)
    return v === undefined ? null : v
  }

  /** Send pending edits across the boundary. */
  private flush(): void {
    const w = this.w
    if (w.len === 0) return
    const x = this.x
    const ptr = x.alloc(w.len)
    new Uint8Array(x.memory.buffer, ptr, w.len).set(w.bytes.subarray(0, w.len))
    x.engine_apply(this.handle, ptr, w.len)
    x.dealloc(ptr, w.len)
    w.len = 0
    this.selected = -1
  }

  recalc(): CellAddress[] {
    this.flush()
    const x = this.x
    const ptr = x.engine_recalc(this.handle)
    // The memory may have grown during the call, so views are created afterwards.
    const buffer = x.memory.buffer
    const view = new DataView(buffer)
    const bytes = new Uint8Array(buffer)
    const count = view.getUint32(ptr + 4, true)
    const out: CellAddress[] = new Array(count)
    let pos = ptr + 8
    let lastHandle = -1
    let sheet = ''
    let mirror: Map<number, Scalar> | undefined
    for (let i = 0; i < count; i++) {
      const h = view.getUint32(pos, true)
      const row = view.getUint32(pos + 4, true)
      const col = view.getUint32(pos + 8, true)
      const tag = bytes[pos + 12]!
      pos += 13
      if (h !== lastHandle) {
        lastHandle = h
        sheet = this.ids[h]!
        // A removed sheet still reports its cleared cells, but has no mirror to update.
        mirror = this.handles.get(sheet) === h ? this.values.get(sheet) : undefined
      }
      let value: Scalar
      switch (tag) {
        case 1:
          value = view.getFloat64(pos, true)
          pos += 8
          break
        case 2:
          value = bytes[pos++] === 1
          break
        case 3: {
          const len = view.getUint32(pos, true)
          pos += 4
          value = readString(bytes, pos, len)
          pos += len
          break
        }
        case 4:
          value = { error: ERROR_CODES[bytes[pos++]!] ?? '#ERROR!' }
          break
        default:
          value = null
      }
      if (mirror) {
        if (value === null) mirror.delete(row * MAX_COLS + col)
        else mirror.set(row * MAX_COLS + col, value)
      }
      out[i] = { sheet, row, col }
    }
    return out
  }

  evaluate(sheetId: string, formula: string, row = 0, col = 0): Scalar {
    const h = this.handles.get(sheetId)
    if (h === undefined) return { error: '#REF!' }
    this.flush()
    const w = this.w
    w.u32(h)
    w.u32(row)
    w.u32(col)
    w.str(formula)
    const x = this.x
    const ptr = x.alloc(w.len)
    new Uint8Array(x.memory.buffer, ptr, w.len).set(w.bytes.subarray(0, w.len))
    const out = x.engine_evaluate(this.handle, ptr, w.len)
    x.dealloc(ptr, w.len)
    w.len = 0
    const view = new DataView(x.memory.buffer)
    const bytes = new Uint8Array(x.memory.buffer)
    switch (bytes[out]) {
      case 1:
        return view.getFloat64(out + 1, true)
      case 2:
        return bytes[out + 1] === 1
      case 3:
        return readString(bytes, out + 5, view.getUint32(out + 1, true))
      case 4:
        return { error: ERROR_CODES[bytes[out + 1]!] ?? '#ERROR!' }
      default:
        return null
    }
  }
}

function readString(bytes: Uint8Array, pos: number, len: number): string {
  if (len < 32) {
    // Short ASCII strings are quicker to build directly than through TextDecoder.
    let s = ''
    let i = 0
    for (; i < len; i++) {
      const c = bytes[pos + i]!
      if (c > 0x7f) break
      s += String.fromCharCode(c)
    }
    if (i === len) return s
  }
  return decoder.decode(bytes.subarray(pos, pos + len))
}

const imports = {
  env: {
    host_random: () => Math.random(),
    host_now_ms: () => Date.now(),
    host_tz_offset_min: () => new Date().getTimezoneOffset(),
  },
}

/** Location of the compiled module, for `fetch(wasmUrl)` in a bundled app. */
export const wasmUrl = new URL('../pkg/xyne_sheets_engine.wasm', import.meta.url)

/**
 * Compile the module and return a factory. One compiled module serves any
 * number of workbooks; each call to the factory makes an independent engine.
 */
export async function instantiateWasmEngine(source: BufferSource | Response | Promise<Response>): Promise<() => WasmEngine> {
  const src = await source
  let instance: WebAssembly.Instance
  if (typeof Response !== 'undefined' && src instanceof Response) {
    // Streaming compilation needs the right MIME type; fall back to the bytes when it is missing.
    const bytes = src.clone()
    try {
      instance = (await WebAssembly.instantiateStreaming(src, imports)).instance
    } catch {
      instance = (await WebAssembly.instantiate(await bytes.arrayBuffer(), imports)).instance
    }
  } else {
    instance = (await WebAssembly.instantiate(src as BufferSource, imports)).instance
  }
  const exports = instance.exports as unknown as Exports
  return () => new WasmEngine(exports)
}

/** Synchronous variant for Node, workers and tests (browsers refuse to compile large modules synchronously on the main thread). */
export function instantiateWasmEngineSync(bytes: BufferSource): () => WasmEngine {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), imports)
  const exports = instance.exports as unknown as Exports
  return () => new WasmEngine(exports)
}

export { isError }
