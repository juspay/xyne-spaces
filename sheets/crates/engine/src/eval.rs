//! Formula evaluation; a port of `packages/engine/src/eval.ts`.

use std::rc::Rc;

use crate::engine::Engine;
use crate::functions;
use crate::lexer::Op;
use crate::parser::Node;
use crate::value::*;

/// A rectangle of values: a lazy view onto a sheet, or a computed array.
#[derive(Clone)]
pub enum Matrix {
    /// `rows`/`cols` are already clipped to the sheet's used area.
    Range { sheet: u32, r1: u32, c1: u32, rows: u32, cols: u32 },
    Arr(Rc<Arr>),
}

/// A computed array. Rows may be ragged; the width is that of the first row.
pub struct Arr {
    pub cols: usize,
    pub data: Vec<Vec<Scalar>>,
}

#[derive(Clone)]
pub enum Value {
    S(Scalar),
    M(Matrix),
}

pub struct Ctx<'a> {
    pub eng: &'a Engine,
    /// Interned lower-cased name of the sheet the formula lives in.
    pub sheet: u32,
    pub row: u32,
    pub col: u32,
    pub name_depth: u32,
}

impl Matrix {
    pub fn of(data: Vec<Vec<Scalar>>) -> Matrix {
        let cols = data.first().map_or(0, |r| r.len());
        Matrix::Arr(Rc::new(Arr { cols, data }))
    }
    pub fn rows(&self) -> usize {
        match self {
            Matrix::Range { rows, .. } => *rows as usize,
            Matrix::Arr(a) => a.data.len(),
        }
    }
    pub fn cols(&self) -> usize {
        match self {
            Matrix::Range { cols, .. } => *cols as usize,
            Matrix::Arr(a) => a.cols,
        }
    }
    pub fn origin(&self) -> Option<(u32, u32)> {
        match self {
            Matrix::Range { r1, c1, .. } => Some((*r1, *c1)),
            Matrix::Arr(_) => None,
        }
    }
    pub fn get(&self, eng: &Engine, r: usize, c: usize) -> Scalar {
        match self {
            Matrix::Range { sheet, r1, c1, rows, cols } => {
                if r < *rows as usize && c < *cols as usize {
                    eng.sheet(*sheet).value_at(r1 + r as u32, c1 + c as u32)
                } else {
                    Scalar::Empty
                }
            }
            Matrix::Arr(a) => a.data.get(r).and_then(|row| row.get(c)).cloned().unwrap_or(Scalar::Empty),
        }
    }
    /// Visit values. A sheet range yields only non-empty cells (so A:A costs the filled cells);
    /// a computed array yields every element.
    pub fn each(&self, eng: &Engine, f: &mut dyn FnMut(&Scalar) -> R<()>) -> R<()> {
        match self {
            Matrix::Range { sheet, r1, c1, rows, cols } => {
                let sh = eng.sheet(*sheet);
                let (r_end, c_end) = (r1 + rows - 1, c1 + cols - 1);
                if *rows as u64 * *cols as u64 > sh.live as u64 * 2 {
                    for cell in sh.slots.iter().flatten() {
                        if !cell.value.is_empty() && cell.row >= *r1 && cell.row <= r_end && cell.col >= *c1 && cell.col <= c_end {
                            f(&cell.value)?;
                        }
                    }
                } else {
                    for r in *r1..=r_end {
                        for c in *c1..=c_end {
                            if let Some(v) = sh.value_ref(r, c) {
                                if !v.is_empty() {
                                    f(v)?;
                                }
                            }
                        }
                    }
                }
                Ok(())
            }
            Matrix::Arr(a) => {
                let empty = Scalar::Empty;
                for row in &a.data {
                    for c in 0..a.cols {
                        f(row.get(c).unwrap_or(&empty))?;
                    }
                }
                Ok(())
            }
        }
    }
    pub fn to_array(&self, eng: &Engine) -> Vec<Vec<Scalar>> {
        (0..self.rows()).map(|r| (0..self.cols()).map(|c| self.get(eng, r, c)).collect()).collect()
    }
}

/// Collapse to one value: the top-left element.
pub fn scalar(v: &Value, eng: &Engine) -> Scalar {
    match v {
        Value::S(s) => s.clone(),
        Value::M(m) => m.get(eng, 0, 0),
    }
}

/// Collapse to one value with implicit intersection against the formula's own row or column.
pub fn scalar_at(v: &Value, ctx: &Ctx) -> Scalar {
    match v {
        Value::S(s) => s.clone(),
        Value::M(m) => {
            let (rows, cols) = (m.rows(), m.cols());
            if !(rows == 1 && cols == 1) {
                if let Some((r0, c0)) = m.origin() {
                    if cols == 1 && ctx.row >= r0 && ((ctx.row - r0) as usize) < rows {
                        return m.get(ctx.eng, (ctx.row - r0) as usize, 0);
                    }
                    if rows == 1 && ctx.col >= c0 && ((ctx.col - c0) as usize) < cols {
                        return m.get(ctx.eng, 0, (ctx.col - c0) as usize);
                    }
                }
            }
            m.get(ctx.eng, 0, 0)
        }
    }
}

fn binary_scalar(op: Op, a: &Scalar, b: &Scalar) -> R<Scalar> {
    Ok(match op {
        Op::Add => Scalar::Num(clean(to_number(a)? + to_number(b)?)?),
        Op::Sub => Scalar::Num(clean(to_number(a)? - to_number(b)?)?),
        Op::Mul => Scalar::Num(clean(to_number(a)? * to_number(b)?)?),
        Op::Div => {
            let x = to_number(a)?;
            let d = to_number(b)?;
            if d == 0.0 {
                return Err(E::Div0);
            }
            Scalar::Num(clean(x / d)?)
        }
        Op::Pow => {
            let x = to_number(a)?;
            let y = to_number(b)?;
            if x == 0.0 && y < 0.0 {
                return Err(E::Div0);
            }
            Scalar::Num(clean(js_pow(x, y))?)
        }
        Op::Cat => {
            let x = to_text(a)?;
            let y = to_text(b)?;
            let mut s = String::with_capacity(x.len() + y.len());
            s.push_str(&x);
            s.push_str(&y);
            Scalar::Str(Rc::from(s))
        }
        Op::Eq => Scalar::Bool(compare(a, b)? == 0.0),
        Op::Ne => Scalar::Bool(compare(a, b)? != 0.0),
        Op::Lt => Scalar::Bool(compare(a, b)? < 0.0),
        Op::Gt => Scalar::Bool(compare(a, b)? > 0.0),
        Op::Le => Scalar::Bool(compare(a, b)? <= 0.0),
        Op::Ge => Scalar::Bool(compare(a, b)? >= 0.0),
        Op::Pct => Scalar::Empty,
    })
}

fn big(v: &Value) -> Option<&Matrix> {
    match v {
        Value::M(m) if m.rows() > 1 || m.cols() > 1 => Some(m),
        _ => None,
    }
}

/// Apply a scalar operation element-wise when either side is an array.
fn lift(a: &Value, b: &Value, eng: &Engine, f: &dyn Fn(&Scalar, &Scalar) -> R<Scalar>) -> R<Value> {
    let (am, bm) = (big(a), big(b));
    if am.is_none() && bm.is_none() {
        return Ok(Value::S(f(&scalar(a, eng), &scalar(b, eng))?));
    }
    let rows = am.map_or(1, |m| m.rows()).max(bm.map_or(1, |m| m.rows()));
    let cols = am.map_or(1, |m| m.cols()).max(bm.map_or(1, |m| m.cols()));
    if rows as u64 * cols as u64 > 2_000_000 {
        return Err(E::Num);
    }
    let pick = |m: Option<&Matrix>, v: &Value, r: usize, c: usize| -> Scalar {
        match m {
            None => scalar(v, eng),
            Some(m) => {
                if (m.rows() > 1 && r >= m.rows()) || (m.cols() > 1 && c >= m.cols()) {
                    Scalar::Err(E::NA)
                } else {
                    m.get(eng, if m.rows() == 1 { 0 } else { r }, if m.cols() == 1 { 0 } else { c })
                }
            }
        }
    };
    let mut out = Vec::with_capacity(rows);
    for r in 0..rows {
        let mut row = Vec::with_capacity(cols);
        for c in 0..cols {
            row.push(match f(&pick(am, a, r, c), &pick(bm, b, r, c)) {
                Ok(v) => v,
                Err(e) => Scalar::Err(e),
            });
        }
        out.push(row);
    }
    Ok(Value::M(Matrix::of(out)))
}

/// Deepest nesting of sub-expressions; beyond this the formula evaluates to #ERROR!.
const MAX_EVAL_DEPTH: u32 = 9000;

pub fn eval(node: &Node, ctx: &Ctx) -> R<Value> {
    let eng = ctx.eng;
    let depth = eng.depth.get();
    if depth > MAX_EVAL_DEPTH {
        return Err(E::Error);
    }
    eng.depth.set(depth + 1);
    let out = eval_inner(node, ctx);
    eng.depth.set(depth);
    out
}

fn eval_inner(node: &Node, ctx: &Ctx) -> R<Value> {
    let eng = ctx.eng;
    let empty = Value::S(Scalar::Empty);
    match node {
        Node::Num(v) => Ok(Value::S(Scalar::Num(*v))),
        Node::Str(v) => Ok(Value::S(Scalar::Str(v.clone()))),
        Node::Bool(v) => Ok(Value::S(Scalar::Bool(*v))),
        Node::Err(e) => Err(*e),
        Node::Cell { sheet, row, col } => {
            let idx = eng.sheet_by_name(sheet.unwrap_or(ctx.sheet)).ok_or(E::Ref)?;
            Ok(Value::S(eng.sheet(idx).value_at(*row, *col)))
        }
        Node::Range { sheet, r1, c1, r2, c2 } => {
            let idx = eng.sheet_by_name(sheet.unwrap_or(ctx.sheet)).ok_or(E::Ref)?;
            let sh = eng.sheet(idx);
            // Clip unbounded ends (A:A, 1:1) to the used area; cells beyond it are empty anyway.
            let r_end = (*r2).min(sh.max_row.max(*r1));
            let c_end = (*c2).min(sh.max_col.max(*c1));
            Ok(Value::M(Matrix::Range { sheet: idx, r1: *r1, c1: *c1, rows: r_end - r1 + 1, cols: c_end - c1 + 1 }))
        }
        Node::Name(name) => {
            let def = eng.names.get(&**name).ok_or(E::Name)?;
            if ctx.name_depth > 32 {
                return Err(E::Cycle);
            }
            eval(def, &Ctx { eng, sheet: ctx.sheet, row: ctx.row, col: ctx.col, name_depth: ctx.name_depth + 1 })
        }
        Node::Neg(x) => lift(&eval(x, ctx)?, &empty, eng, &|v, _| Ok(Scalar::Num(-to_number(v)?))),
        Node::Percent(x) => lift(&eval(x, ctx)?, &empty, eng, &|v, _| Ok(Scalar::Num(clean(to_number(v)? / 100.0)?))),
        Node::Plus(x) => lift(&eval(x, ctx)?, &empty, eng, &|v, _| match v {
            Scalar::Err(e) => Err(*e),
            other => Ok(other.clone()),
        }),
        Node::Binary(op, l, r) => {
            let a = eval(l, ctx)?;
            let b = eval(r, ctx)?;
            // The common case, kept free of the array machinery.
            if let (Value::S(x), Value::S(y)) = (&a, &b) {
                return Ok(Value::S(binary_scalar(*op, x, y)?));
            }
            let op = *op;
            lift(&a, &b, eng, &move |x, y| binary_scalar(op, x, y))
        }
        Node::Array(rows) => {
            let mut out = Vec::with_capacity(rows.len());
            for row in rows {
                let mut r = Vec::with_capacity(row.len());
                for n in row {
                    r.push(scalar(&eval(n, ctx)?, eng));
                }
                out.push(r);
            }
            Ok(Value::M(Matrix::of(out)))
        }
        Node::Call { f, args } => functions::call(*f, args, ctx),
    }
}

/// Largest array a single formula may fill into the grid.
pub const MAX_SPILL: u64 = 1_000_000;

/// Evaluate a formula for a cell that may fill its neighbours. A computed array (anything but a
/// plain reference to a range) larger than one cell comes back as the second element, to be laid
/// out from the formula's cell; a range reference keeps its implicit intersection.
pub fn evaluate_formula(node: &Node, ctx: &Ctx) -> (Scalar, Option<Vec<Vec<Scalar>>>) {
    ctx.eng.depth.set(0);
    match eval(node, ctx) {
        Ok(Value::M(Matrix::Arr(a))) if a.data.len() > 1 || a.cols > 1 => {
            if a.data.len() as u64 * a.cols as u64 > MAX_SPILL {
                return (Scalar::Err(E::Num), None);
            }
            let mut out: Vec<Vec<Scalar>> = Vec::with_capacity(a.data.len());
            for row in &a.data {
                let mut line = Vec::with_capacity(a.cols);
                for c in 0..a.cols {
                    line.push(match row.get(c) {
                        Some(Scalar::Num(n)) if !n.is_finite() => Scalar::Err(E::Num),
                        Some(v) => v.clone(),
                        None => Scalar::Empty,
                    });
                }
                out.push(line);
            }
            (out[0].first().cloned().unwrap_or(Scalar::Empty), Some(out))
        }
        Ok(v) => (
            match scalar_at(&v, ctx) {
                Scalar::Empty => Scalar::Num(0.0),
                Scalar::Num(n) if !n.is_finite() => Scalar::Err(E::Num),
                other => other,
            },
            None,
        ),
        Err(e) => (Scalar::Err(e), None),
    }
}

/// Evaluate a formula for a cell: always yields one scalar.
pub fn evaluate_cell(node: &Node, ctx: &Ctx) -> Scalar {
    ctx.eng.depth.set(0);
    match eval(node, ctx) {
        Ok(v) => match scalar_at(&v, ctx) {
            // A formula that resolves to an empty cell shows 0, as in Excel.
            Scalar::Empty => Scalar::Num(0.0),
            Scalar::Num(n) if !n.is_finite() => Scalar::Err(E::Num),
            other => other,
        },
        Err(e) => Scalar::Err(e),
    }
}
