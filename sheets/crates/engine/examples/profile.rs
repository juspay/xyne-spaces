//! Phase timings for the engine, natively: `cargo run --release --example profile`.
use std::time::Instant;
use xyne_sheets_engine::engine::{CellIn, Engine};
use xyne_sheets_engine::parser::parse;
use xyne_sheets_engine::value::Scalar;

fn main() {
    let n = 200_000u32;
    let formulas: Vec<String> = (0..n).map(|r| format!("A{}*2+IF(MOD(A{},2)=0,1,0)", r + 1, r + 1)).collect();
    let t = Instant::now();
    let mut nodes = Vec::with_capacity(n as usize);
    for f in &formulas {
        nodes.push(parse(f, &mut |_| 0).ok());
    }
    println!("parse only        {:>7.1} ms", t.elapsed().as_secs_f64() * 1e3);
    let t = Instant::now();
    drop(nodes);
    println!("drop asts         {:>7.1} ms", t.elapsed().as_secs_f64() * 1e3);

    let mut e = Engine::new();
    e.set_sheet(0, "S");
    let t = Instant::now();
    for r in 0..n {
        e.set_cell(0, r, 0, CellIn::Value(Scalar::Num(r as f64)));
    }
    println!("set values        {:>7.1} ms", t.elapsed().as_secs_f64() * 1e3);
    let t = Instant::now();
    for r in 0..n {
        e.set_cell(0, r, 1, CellIn::Formula(&formulas[r as usize]));
    }
    println!("set formulas      {:>7.1} ms", t.elapsed().as_secs_f64() * 1e3);
    let t = Instant::now();
    let changed = e.recalc();
    println!("first recalc      {:>7.1} ms ({} changed)", t.elapsed().as_secs_f64() * 1e3, changed.len());
    for r in 0..n {
        e.set_cell(0, r, 0, CellIn::Value(Scalar::Num(r as f64 + 1.0)));
    }
    let t = Instant::now();
    let changed = e.recalc();
    println!("recalc all inputs {:>7.1} ms ({} changed)", t.elapsed().as_secs_f64() * 1e3, changed.len());
}
