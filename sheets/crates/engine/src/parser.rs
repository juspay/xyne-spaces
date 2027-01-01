//! Pratt parser; a port of `packages/engine/src/parser.ts`.

use std::rc::Rc;

use crate::functions::Func;
use crate::lexer::{tokenize, Op, RefPoint, SyntaxError, Tok, MAX_COLS, MAX_ROWS};
use crate::value::E;

#[derive(Debug)]
pub enum Node {
    Num(f64),
    Str(Rc<str>),
    Bool(bool),
    Err(E),
    /// `sheet` is the interned id of the lower-cased sheet name, when qualified.
    Cell { sheet: Option<u32>, row: u32, col: u32 },
    Range { sheet: Option<u32>, r1: u32, c1: u32, r2: u32, c2: u32 },
    /// Lower-cased defined name.
    Name(Rc<str>),
    Call { f: Option<Func>, args: Vec<Option<Node>> },
    Neg(Box<Node>),
    Plus(Box<Node>),
    Percent(Box<Node>),
    Binary(Op, Box<Node>, Box<Node>),
    Array(Vec<Vec<Node>>),
}

const PERCENT_BP: u8 = 6;
const UNARY_BP: u8 = 7;
/// Longest formula accepted, and deepest nesting of parentheses, calls and unary operators.
const MAX_LEN: usize = 16_384;
const MAX_DEPTH: u32 = 400;

fn binding(op: Op) -> u8 {
    match op {
        Op::Eq | Op::Ne | Op::Lt | Op::Gt | Op::Le | Op::Ge => 1,
        Op::Cat => 2,
        Op::Add | Op::Sub => 3,
        Op::Mul | Op::Div => 4,
        Op::Pow => 5,
        Op::Pct => PERCENT_BP,
    }
}

struct Parser<'a> {
    toks: Vec<Tok>,
    i: usize,
    depth: u32,
    intern: &'a mut dyn FnMut(&str) -> u32,
}

impl Parser<'_> {
    fn is_p(&self, c: char) -> bool {
        matches!(self.toks.get(self.i), Some(Tok::P(x)) if *x == c)
    }
    fn expect(&mut self, c: char) -> Result<(), SyntaxError> {
        if !self.is_p(c) {
            return Err(SyntaxError);
        }
        self.i += 1;
        Ok(())
    }

    fn primary(&mut self) -> Result<Node, SyntaxError> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(SyntaxError);
        }
        let i = self.i;
        self.i += 1;
        let tok = std::mem::replace(self.toks.get_mut(i).ok_or(SyntaxError)?, Tok::P(' '));
        let node = match tok {
            Tok::Num(v) => Node::Num(v),
            Tok::Str(v) => Node::Str(Rc::from(v)),
            Tok::Bool(v) => Node::Bool(v),
            Tok::Err(v) => Node::Err(v),
            Tok::Ref { sheet, a, b } => {
                let sheet = sheet.map(|s| (self.intern)(&s.to_lowercase()));
                reference(sheet, a, b)
            }
            Tok::Name(v) => Node::Name(Rc::from(v.to_lowercase())),
            Tok::Func(f) => {
                self.expect('(')?;
                let mut args = Vec::new();
                if self.is_p(')') {
                    self.i += 1;
                } else {
                    loop {
                        // An empty slot ("IF(a,,b)") is a missing argument, not an error.
                        if self.is_p(',') || self.is_p(')') {
                            args.push(None);
                        } else {
                            args.push(Some(self.expr(0)?));
                        }
                        if self.is_p(',') {
                            self.i += 1;
                            continue;
                        }
                        self.expect(')')?;
                        break;
                    }
                }
                Node::Call { f, args }
            }
            Tok::Op(Op::Sub) => Node::Neg(Box::new(self.expr(UNARY_BP)?)),
            Tok::Op(Op::Add) => Node::Plus(Box::new(self.expr(UNARY_BP)?)),
            Tok::P('(') => {
                let e = self.expr(0)?;
                self.expect(')')?;
                e
            }
            Tok::P('{') => {
                let mut rows: Vec<Vec<Node>> = vec![Vec::new()];
                loop {
                    let e = self.expr(0)?;
                    rows.last_mut().unwrap().push(e);
                    let sep = self.toks.get(self.i);
                    self.i += 1;
                    match sep {
                        Some(Tok::P(',')) => continue,
                        Some(Tok::P(';')) => rows.push(Vec::new()),
                        Some(Tok::P('}')) => break,
                        _ => return Err(SyntaxError),
                    }
                }
                Node::Array(rows)
            }
            _ => return Err(SyntaxError),
        };
        self.depth -= 1;
        Ok(node)
    }

    fn expr(&mut self, min_bp: u8) -> Result<Node, SyntaxError> {
        let mut left = self.primary()?;
        while let Some(Tok::Op(op)) = self.toks.get(self.i) {
            let op = *op;
            if op == Op::Pct {
                if PERCENT_BP < min_bp {
                    break;
                }
                self.i += 1;
                left = Node::Percent(Box::new(left));
                continue;
            }
            if binding(op) <= min_bp {
                break;
            }
            self.i += 1;
            let right = self.expr(binding(op))?;
            left = Node::Binary(op, Box::new(left), Box::new(right));
        }
        Ok(left)
    }
}

fn reference(sheet: Option<u32>, a: RefPoint, b: Option<RefPoint>) -> Node {
    match b {
        None => Node::Cell { sheet, row: a.row.unwrap_or(0), col: a.col.unwrap_or(0) },
        Some(b) => Node::Range {
            sheet,
            r1: a.row.unwrap_or(0).min(b.row.unwrap_or(0)),
            r2: match (a.row, b.row) {
                (Some(x), Some(y)) => x.max(y),
                _ => MAX_ROWS - 1,
            },
            c1: a.col.unwrap_or(0).min(b.col.unwrap_or(0)),
            c2: match (a.col, b.col) {
                (Some(x), Some(y)) => x.max(y),
                _ => MAX_COLS - 1,
            },
        },
    }
}

/// Parse formula text. `intern` maps a lower-cased sheet name to its id.
pub fn parse(src: &str, intern: &mut dyn FnMut(&str) -> u32) -> Result<Node, SyntaxError> {
    if src.len() > MAX_LEN {
        return Err(SyntaxError);
    }
    let toks = tokenize(src)?;
    if toks.is_empty() {
        return Err(SyntaxError);
    }
    let mut p = Parser { toks, i: 0, depth: 0, intern };
    let root = p.expr(0)?;
    if p.i < p.toks.len() {
        return Err(SyntaxError);
    }
    Ok(root)
}
