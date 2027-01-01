//! xyne-sheets calculation engine.
//!
//! The crate is plain Rust (`Engine`) with a small C ABI on top for
//! WebAssembly. Calls across the boundary are batched: the host encodes many
//! edits into one command buffer, and one recalculation returns every changed
//! value in one result buffer. Nothing crosses per cell.

pub mod dates;
pub mod engine;
pub mod eval;
pub mod functions;
pub mod lexer;
pub mod numfmt;
pub mod parser;
pub mod value;

use engine::{split, CellIn, Engine};
use value::{Scalar, E};

/// An engine plus the buffer its last result was written to.
pub struct Handle {
    engine: Engine,
    out: Vec<u8>,
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` must come from `alloc(len)`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

#[no_mangle]
pub extern "C" fn engine_new() -> *mut Handle {
    Box::into_raw(Box::new(Handle { engine: Engine::new(), out: Vec::new() }))
}

/// # Safety
/// `h` must come from `engine_new` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn engine_free(h: *mut Handle) {
    drop(Box::from_raw(h));
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn u8(&mut self) -> u8 {
        let v = self.buf[self.pos];
        self.pos += 1;
        v
    }
    fn u32(&mut self) -> u32 {
        let v = u32::from_le_bytes(self.buf[self.pos..self.pos + 4].try_into().unwrap());
        self.pos += 4;
        v
    }
    fn f64(&mut self) -> f64 {
        let v = f64::from_le_bytes(self.buf[self.pos..self.pos + 8].try_into().unwrap());
        self.pos += 8;
        v
    }
    fn str(&mut self) -> &'a str {
        let len = self.u32() as usize;
        let bytes = &self.buf[self.pos..self.pos + len];
        self.pos += len;
        std::str::from_utf8(bytes).unwrap_or("")
    }
}

// Command opcodes; keep in sync with packages/engine-wasm/src/index.ts.
const OP_SET_SHEET: u8 = 1;
const OP_REMOVE_SHEET: u8 = 2;
const OP_CLEAR_SHEET: u8 = 3;
const OP_SET_NAME: u8 = 4;
const OP_REMOVE_NAME: u8 = 5;
const OP_DATE1904: u8 = 6;
const OP_SELECT: u8 = 7;
const OP_ROW_HIDDEN: u8 = 8;
const OP_EMPTY: u8 = 10;
const OP_NUM: u8 = 11;
const OP_BOOL: u8 = 12;
const OP_STR: u8 = 13;
const OP_ERR: u8 = 14;
const OP_FORMULA: u8 = 15;

fn apply(engine: &mut Engine, buf: &[u8]) {
    let mut r = Reader { buf, pos: 0 };
    let mut sheet = 0u32;
    while r.pos < buf.len() {
        match r.u8() {
            OP_SET_SHEET => {
                let h = r.u32();
                engine.set_sheet(h, r.str());
            }
            OP_REMOVE_SHEET => engine.remove_sheet(r.u32()),
            OP_CLEAR_SHEET => engine.clear_sheet(r.u32()),
            OP_SET_NAME => {
                let name = r.str();
                engine.set_name(name, Some(r.str()));
            }
            OP_REMOVE_NAME => engine.set_name(r.str(), None),
            OP_DATE1904 => engine.date1904 = r.u8() != 0,
            OP_SELECT => sheet = r.u32(),
            OP_ROW_HIDDEN => {
                let row = r.u32();
                let layer = r.u8();
                engine.set_row_hidden(sheet, row, layer, r.u8() != 0);
            }
            op => {
                let (row, col) = (r.u32(), r.u32());
                let input = match op {
                    OP_EMPTY => CellIn::Empty,
                    OP_NUM => CellIn::Value(Scalar::Num(r.f64())),
                    OP_BOOL => CellIn::Value(Scalar::Bool(r.u8() != 0)),
                    OP_STR => CellIn::Value(Scalar::str(r.str())),
                    OP_ERR => CellIn::Value(Scalar::Err(E::from_u8(r.u8()))),
                    OP_FORMULA => CellIn::Formula(r.str()),
                    _ => return, // unknown opcode: the rest of the buffer cannot be trusted
                };
                engine.set_cell(sheet, row, col, input);
            }
        }
    }
}

fn write_value(out: &mut Vec<u8>, v: &Scalar) {
    match v {
        Scalar::Empty => out.push(0),
        Scalar::Num(x) => {
            out.push(1);
            out.extend_from_slice(&x.to_le_bytes());
        }
        Scalar::Bool(x) => out.extend_from_slice(&[2, *x as u8]),
        Scalar::Str(x) => {
            out.push(3);
            out.extend_from_slice(&(x.len() as u32).to_le_bytes());
            out.extend_from_slice(x.as_bytes());
        }
        Scalar::Err(e) => out.extend_from_slice(&[4, *e as u8]),
    }
}

/// Apply a command buffer.
///
/// # Safety
/// `h` must be a live handle; `ptr..ptr+len` must be readable.
#[no_mangle]
pub unsafe extern "C" fn engine_apply(h: *mut Handle, ptr: *const u8, len: usize) {
    apply(&mut (*h).engine, std::slice::from_raw_parts(ptr, len));
}

/// Recalculate. Returns a buffer: u32 byte length, u32 count, then per changed
/// cell: u32 sheet, u32 row, u32 col, u8 tag, payload. Valid until the next call.
///
/// # Safety
/// `h` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn engine_recalc(h: *mut Handle) -> *const u8 {
    let h = &mut *h;
    let mut changed = h.engine.recalc();
    changed.sort_unstable();
    changed.dedup();
    let out = &mut h.out;
    out.clear();
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&(changed.len() as u32).to_le_bytes());
    for c in changed {
        let (sheet, row, col) = split(c);
        out.extend_from_slice(&sheet.to_le_bytes());
        out.extend_from_slice(&row.to_le_bytes());
        out.extend_from_slice(&col.to_le_bytes());
        write_value(out, &h.engine.get_value(sheet, row, col));
    }
    let len = out.len() as u32;
    out[..4].copy_from_slice(&len.to_le_bytes());
    out.as_ptr()
}

/// Evaluate a one-off formula. Input: u32 sheet, u32 row, u32 col, string.
/// Returns a buffer holding one tagged value. Valid until the next call.
///
/// # Safety
/// `h` must be a live handle; `ptr..ptr+len` must be readable.
#[no_mangle]
pub unsafe extern "C" fn engine_evaluate(h: *mut Handle, ptr: *const u8, len: usize) -> *const u8 {
    let h = &mut *h;
    let mut r = Reader { buf: std::slice::from_raw_parts(ptr, len), pos: 0 };
    let (sheet, row, col) = (r.u32(), r.u32(), r.u32());
    let value = h.engine.evaluate(sheet, r.str(), row, col);
    h.out.clear();
    write_value(&mut h.out, &value);
    h.out.as_ptr()
}
