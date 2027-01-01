//! Lexical grammar of formulas; a port of `packages/core/src/formula/lexer.ts`.

use crate::functions::{lookup, Func};
use crate::value::{is_js_space, E};

pub const MAX_ROWS: u32 = 1_048_576;
pub const MAX_COLS: u32 = 16_384;

/// One end of a reference. `None` on an axis means "the whole axis" (A:A, 1:1).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RefPoint {
    pub row: Option<u32>,
    pub col: Option<u32>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Op {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Cat,
    Eq,
    Ne,
    Lt,
    Gt,
    Le,
    Ge,
    Pct,
}

#[derive(Debug)]
pub enum Tok {
    Num(f64),
    Str(String),
    Bool(bool),
    Err(E),
    Ref { sheet: Option<String>, a: RefPoint, b: Option<RefPoint> },
    /// A call; `None` when the function is unknown.
    Func(Option<Func>),
    Name(String),
    Op(Op),
    P(char),
}

pub struct SyntaxError;

fn is_ident_char(c: Option<&char>) -> bool {
    matches!(c, Some(&c) if c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '\\' || c >= '\u{a0}')
}

fn letters_to_col(s: &[char]) -> Option<u32> {
    let mut n = 0u32;
    for c in s {
        n = n * 26 + (c.to_ascii_uppercase() as u32 - 64);
    }
    if n == 0 || n > MAX_COLS {
        None
    } else {
        Some(n - 1)
    }
}

/// `(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})` at `pos`: the point (if on the grid) and the end offset.
fn cell_at(s: &[char], pos: usize) -> Option<(Option<RefPoint>, usize)> {
    let mut i = pos;
    if s.get(i) == Some(&'$') {
        i += 1;
    }
    let ls = i;
    while i < s.len() && s[i].is_ascii_alphabetic() {
        i += 1;
    }
    if i == ls || i - ls > 3 {
        return None;
    }
    let le = i;
    if s.get(i) == Some(&'$') {
        i += 1;
    }
    let ds = i;
    let mut row: u64 = 0;
    while i < s.len() && s[i].is_ascii_digit() && i - ds < 7 {
        row = row * 10 + s[i] as u64 - 48;
        i += 1;
    }
    if i == ds {
        return None;
    }
    let col = letters_to_col(&s[ls..le]);
    let point = match col {
        Some(col) if row >= 1 && row <= MAX_ROWS as u64 => Some(RefPoint { row: Some(row as u32 - 1), col: Some(col) }),
        _ => None,
    };
    Some((point, i))
}

/// A reference body (no sheet prefix) at `pos`.
fn ref_body(s: &[char], pos: usize) -> Option<(RefPoint, Option<RefPoint>, usize)> {
    if let Some((Some(a), end)) = cell_at(s, pos) {
        if s.get(end) == Some(&':') {
            if let Some((Some(b), end2)) = cell_at(s, end + 1) {
                if !is_ident_char(s.get(end2)) {
                    return Some((a, Some(b), end2));
                }
            }
        }
        // "A1" must not be the prefix of a longer identifier (LOG10, A1B) or a call.
        if !is_ident_char(s.get(end)) && s.get(end) != Some(&'(') {
            return Some((a, None, end));
        }
    }
    // Column range: (\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})
    {
        let mut i = pos;
        if s.get(i) == Some(&'$') {
            i += 1;
        }
        let ls = i;
        while i < s.len() && s[i].is_ascii_alphabetic() {
            i += 1;
        }
        if i > ls && i - ls <= 3 && s.get(i) == Some(&':') {
            let le = i;
            i += 1;
            if s.get(i) == Some(&'$') {
                i += 1;
            }
            let ls2 = i;
            while i < s.len() && s[i].is_ascii_alphabetic() && i - ls2 < 3 {
                i += 1;
            }
            if i > ls2 {
                if let (Some(c1), Some(c2)) = (letters_to_col(&s[ls..le]), letters_to_col(&s[ls2..i])) {
                    if !is_ident_char(s.get(i)) && s.get(i) != Some(&'(') {
                        return Some((RefPoint { row: None, col: Some(c1) }, Some(RefPoint { row: None, col: Some(c2) }), i));
                    }
                }
            }
        }
    }
    // Row range: (\$?)(\d{1,7}):(\$?)(\d{1,7})
    {
        let mut i = pos;
        if s.get(i) == Some(&'$') {
            i += 1;
        }
        let ds = i;
        let mut r1: u64 = 0;
        while i < s.len() && s[i].is_ascii_digit() {
            r1 = r1.saturating_mul(10) + s[i] as u64 - 48;
            i += 1;
        }
        if i > ds && i - ds <= 7 && s.get(i) == Some(&':') {
            i += 1;
            if s.get(i) == Some(&'$') {
                i += 1;
            }
            let ds2 = i;
            let mut r2: u64 = 0;
            while i < s.len() && s[i].is_ascii_digit() && i - ds2 < 7 {
                r2 = r2 * 10 + s[i] as u64 - 48;
                i += 1;
            }
            if i > ds2 && r1 >= 1 && r2 >= 1 && r1 <= MAX_ROWS as u64 && r2 <= MAX_ROWS as u64 && !is_ident_char(s.get(i)) {
                return Some((RefPoint { row: Some(r1 as u32 - 1), col: None }, Some(RefPoint { row: Some(r2 as u32 - 1), col: None }), i));
            }
        }
    }
    None
}

/// `(?:'((?:[^']|'')+)'|([A-Za-z0-9_. -￿]+))!` at `pos`: (name, quoted, offset after "!").
fn sheet_prefix(s: &[char], pos: usize) -> Option<(String, bool, usize)> {
    if s[pos] == '\'' {
        let mut i = pos + 1;
        let mut name = String::new();
        loop {
            let c = *s.get(i)?;
            if c == '\'' {
                if s.get(i + 1) == Some(&'\'') {
                    name.push('\'');
                    i += 2;
                    continue;
                }
                break;
            }
            name.push(c);
            i += 1;
        }
        if name.is_empty() || s.get(i + 1) != Some(&'!') {
            return None;
        }
        return Some((name, true, i + 2));
    }
    let mut i = pos;
    while i < s.len() && (s[i].is_ascii_alphanumeric() || s[i] == '_' || s[i] == '.' || s[i] >= '\u{a0}') {
        i += 1;
    }
    if i > pos && s.get(i) == Some(&'!') {
        return Some((s[pos..i].iter().collect(), false, i + 1));
    }
    None
}

fn starts_with(s: &[char], pos: usize, text: &str) -> bool {
    let mut i = pos;
    for c in text.chars() {
        if s.get(i) != Some(&c) {
            return false;
        }
        i += 1;
    }
    true
}

const OPS: [(&str, Op); 13] = [
    ("<>", Op::Ne),
    ("<=", Op::Le),
    (">=", Op::Ge),
    ("+", Op::Add),
    ("-", Op::Sub),
    ("*", Op::Mul),
    ("/", Op::Div),
    ("^", Op::Pow),
    ("&", Op::Cat),
    ("=", Op::Eq),
    ("<", Op::Lt),
    (">", Op::Gt),
    ("%", Op::Pct),
];

/// Tokenise formula text (without the leading "="). Whitespace is dropped.
pub fn tokenize(src: &str) -> Result<Vec<Tok>, SyntaxError> {
    let s: Vec<char> = src.chars().collect();
    let mut out = Vec::with_capacity(s.len() / 2 + 2);
    let mut pos = 0;
    while pos < s.len() {
        let ch = s[pos];
        if is_js_space(ch) {
            pos += 1;
            continue;
        }
        if ch == '"' {
            let mut value = String::new();
            pos += 1;
            loop {
                match s.get(pos) {
                    None => return Err(SyntaxError),
                    Some('"') => {
                        if s.get(pos + 1) == Some(&'"') {
                            value.push('"');
                            pos += 2;
                            continue;
                        }
                        pos += 1;
                        break;
                    }
                    Some(&c) => {
                        value.push(c);
                        pos += 1;
                    }
                }
            }
            out.push(Tok::Str(value));
            continue;
        }
        if ch == '#' {
            let upper: String = s[pos..(pos + 8).min(s.len())].iter().collect::<String>().to_uppercase();
            let code = E::prefix_of(&upper).ok_or(SyntaxError)?;
            pos += code.text().chars().count();
            out.push(Tok::Err(code));
            continue;
        }
        if let Some((sheet, quoted, body_start)) = sheet_prefix(&s, pos) {
            if starts_with(&s, body_start, "#REF!") {
                pos = body_start + 5;
                out.push(Tok::Err(E::Ref));
                continue;
            }
            if let Some((a, b, end)) = ref_body(&s, body_start) {
                pos = end;
                out.push(Tok::Ref { sheet: Some(sheet), a, b });
                continue;
            }
            if quoted {
                return Err(SyntaxError);
            }
        }
        if ch == '$' || ch.is_ascii_alphanumeric() {
            if let Some((a, b, end)) = ref_body(&s, pos) {
                pos = end;
                out.push(Tok::Ref { sheet: None, a, b });
                continue;
            }
        }
        // Number: (?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?
        {
            let mut i = pos;
            while i < s.len() && s[i].is_ascii_digit() {
                i += 1;
            }
            let mut ok = i > pos;
            if ok {
                if s.get(i) == Some(&'.') {
                    i += 1;
                    while i < s.len() && s[i].is_ascii_digit() {
                        i += 1;
                    }
                }
            } else if ch == '.' && matches!(s.get(pos + 1), Some(c) if c.is_ascii_digit()) {
                i = pos + 1;
                while i < s.len() && s[i].is_ascii_digit() {
                    i += 1;
                }
                ok = true;
            }
            if ok {
                if matches!(s.get(i), Some('e') | Some('E')) {
                    let mut j = i + 1;
                    if matches!(s.get(j), Some('+') | Some('-')) {
                        j += 1;
                    }
                    let es = j;
                    while j < s.len() && s[j].is_ascii_digit() {
                        j += 1;
                    }
                    if j > es {
                        i = j;
                    }
                }
                // The matched text is ASCII; parse it from the stack when it is short (it nearly always is).
                let mut buf = [0u8; 48];
                let value = if i - pos <= buf.len() {
                    for (k, c) in s[pos..i].iter().enumerate() {
                        buf[k] = *c as u8;
                    }
                    std::str::from_utf8(&buf[..i - pos]).ok().and_then(|t| t.parse().ok())
                } else {
                    s[pos..i].iter().collect::<String>().parse().ok()
                };
                out.push(Tok::Num(value.unwrap_or(f64::NAN)));
                pos = i;
                continue;
            }
        }
        if ch.is_ascii_alphabetic() || ch == '_' || ch == '\\' || ch >= '\u{a0}' {
            let start = pos;
            while is_ident_char(s.get(pos)) {
                pos += 1;
            }
            let mut peek = pos;
            while s.get(peek) == Some(&' ') {
                peek += 1;
            }
            let is_call = s.get(peek) == Some(&'(');
            // Upper-case on the stack for the usual short ASCII identifier; allocate otherwise.
            let mut buf = [0u8; 48];
            let heap;
            let upper: &str = if pos - start <= buf.len() && s[start..pos].iter().all(|c| c.is_ascii()) {
                for (k, c) in s[start..pos].iter().enumerate() {
                    buf[k] = c.to_ascii_uppercase() as u8;
                }
                std::str::from_utf8(&buf[..pos - start]).unwrap_or("")
            } else {
                heap = s[start..pos].iter().collect::<String>().to_uppercase();
                &heap
            };
            if is_call {
                let name = match upper.strip_prefix("_XLFN.") {
                    Some(rest) => rest.strip_prefix("_XLWS.").unwrap_or(rest),
                    None => upper,
                };
                out.push(Tok::Func(lookup(name)));
            } else if upper == "TRUE" || upper == "FALSE" {
                out.push(Tok::Bool(upper == "TRUE"));
            } else {
                out.push(Tok::Name(s[start..pos].iter().collect()));
            }
            continue;
        }
        if let Some((text, op)) = OPS.iter().find(|(t, _)| starts_with(&s, pos, t)) {
            pos += text.len();
            out.push(Tok::Op(*op));
            continue;
        }
        if "(),;{}".contains(ch) {
            pos += 1;
            out.push(Tok::P(ch));
            continue;
        }
        return Err(SyntaxError);
    }
    Ok(out)
}
