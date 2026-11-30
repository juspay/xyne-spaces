//! The value domain and the coercion rules shared by every part of the engine.
//! Behaviour mirrors the TypeScript engine (`packages/engine/src/eval.ts`).

use std::cmp::Ordering;
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
#[repr(u8)]
pub enum E {
    Null,
    Div0,
    Value,
    Ref,
    Name,
    Num,
    NA,
    Cycle,
    Spill,
    Error,
}

pub const ERR_TEXT: [&str; 10] = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#CYCLE!", "#SPILL!", "#ERROR!"];
const ERR_ALL: [E; 10] = [E::Null, E::Div0, E::Value, E::Ref, E::Name, E::Num, E::NA, E::Cycle, E::Spill, E::Error];

impl E {
    pub fn text(self) -> &'static str {
        ERR_TEXT[self as usize]
    }
    pub fn from_u8(n: u8) -> E {
        ERR_ALL.get(n as usize).copied().unwrap_or(E::Error)
    }
    /// The error literal that `upper` starts with, if any.
    pub fn prefix_of(upper: &str) -> Option<E> {
        ERR_ALL.iter().copied().find(|e| upper.starts_with(e.text()))
    }
}

/// Evaluation result: `Err` is a spreadsheet error that unwinds (a "throw" in the TypeScript engine).
pub type R<T> = Result<T, E>;

#[derive(Clone, Debug)]
pub enum Scalar {
    Empty,
    Num(f64),
    Bool(bool),
    Str(Rc<str>),
    Err(E),
}

impl Scalar {
    pub fn str(s: &str) -> Scalar {
        Scalar::Str(Rc::from(s))
    }
    /// JavaScript's `typeof`, for "same type" tests: 0 number, 1 string, 2 boolean, 3 other.
    pub fn kind(&self) -> u8 {
        match self {
            Scalar::Num(_) => 0,
            Scalar::Str(_) => 1,
            Scalar::Bool(_) => 2,
            _ => 3,
        }
    }
    pub fn is_err(&self) -> bool {
        matches!(self, Scalar::Err(_))
    }
    pub fn is_empty(&self) -> bool {
        matches!(self, Scalar::Empty)
    }
}

pub fn scalar_equals(a: &Scalar, b: &Scalar) -> bool {
    match (a, b) {
        (Scalar::Empty, Scalar::Empty) => true,
        (Scalar::Num(x), Scalar::Num(y)) => x == y || (x.is_nan() && y.is_nan()),
        (Scalar::Bool(x), Scalar::Bool(y)) => x == y,
        (Scalar::Str(x), Scalar::Str(y)) => x == y,
        (Scalar::Err(x), Scalar::Err(y)) => x == y,
        _ => false,
    }
}

// ---------- numbers ----------

const POW10: [f64; 23] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22,
];

/// 10^n, exact for |n| <= 22.
pub fn pow10(n: f64) -> f64 {
    if n.fract() == 0.0 && (0.0..=22.0).contains(&n) {
        POW10[n as usize]
    } else {
        10f64.powf(n)
    }
}

/// `Math.pow`, which differs from IEEE pow for a base of exactly +-1 with an infinite exponent.
pub fn js_pow(x: f64, y: f64) -> f64 {
    if y.is_nan() || (x.abs() == 1.0 && y.is_infinite()) {
        return f64::NAN;
    }
    x.powf(y)
}

/// `Math.round`: halves go towards positive infinity.
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// `parseFloat(x.toPrecision(p))`: round to `p` significant decimal digits.
pub fn round_sig(x: f64, p: i32) -> f64 {
    if x == 0.0 || !x.is_finite() {
        return x;
    }
    let ax = x.abs();
    let mut k = p - 1 - ax.log10().floor() as i32;
    // Fast path: scale by an exactly representable power of ten.
    for _ in 0..3 {
        if (0..=22).contains(&k) {
            let y = ax * POW10[k as usize];
            if y < POW10[(p - 1) as usize] {
                k += 1;
                continue;
            }
            if y >= POW10[p as usize] {
                k -= 1;
                continue;
            }
            return (y.round() / POW10[k as usize]).copysign(x);
        } else if (-22..0).contains(&k) {
            let s = POW10[(-k) as usize];
            let y = ax / s;
            if y < POW10[(p - 1) as usize] {
                k += 1;
                continue;
            }
            if y >= POW10[p as usize] {
                k -= 1;
                continue;
            }
            return (y.round() * s).copysign(x);
        }
        break;
    }
    format!("{:.*e}", (p - 1) as usize, x).parse().unwrap_or(x)
}

/// Non-finite results are errors; other results are snapped to 15 significant digits, as Excel does.
#[inline]
pub fn clean(n: f64) -> R<f64> {
    if !n.is_finite() {
        return Err(E::Num);
    }
    if n == 0.0 || n.fract() == 0.0 {
        Ok(n)
    } else {
        Ok(round_sig(n, 15))
    }
}

/// `Number.prototype.toFixed` for 0 <= digits <= 100: exact decimal rounding, ties away from zero.
pub fn to_fixed(x: f64, digits: usize) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return format!("{:.*}", digits, 0.0);
    }
    if x.abs() >= 1e21 {
        return js_number_string(x);
    }
    let ax = x.abs();
    // An exact tie has a terminating expansion one digit longer than asked for, ending in 5.
    let scaled = ax * 2f64.powi(digits as i32 + 1);
    let mut s = if scaled.is_finite() && scaled.fract() == 0.0 {
        let longer = format!("{:.*}", digits + 1, ax);
        if longer.ends_with('5') {
            let mut bytes: Vec<u8> = longer.into_bytes();
            bytes.pop();
            if bytes.last() == Some(&b'.') {
                bytes.pop();
            }
            // Round the truncated magnitude up by one unit in the last place.
            let mut i = bytes.len();
            loop {
                if i == 0 {
                    bytes.insert(0, b'1');
                    break;
                }
                i -= 1;
                if bytes[i] == b'.' {
                    continue;
                }
                if bytes[i] == b'9' {
                    bytes[i] = b'0';
                } else {
                    bytes[i] += 1;
                    break;
                }
            }
            String::from_utf8(bytes).unwrap()
        } else {
            format!("{:.*}", digits, ax)
        }
    } else {
        format!("{:.*}", digits, ax)
    };
    if x < 0.0 {
        s.insert(0, '-');
    }
    s
}

/// `Number.prototype.toString` (shortest digits that round-trip; exponent form outside 1e-7..1e21).
pub fn js_number_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return "0".into();
    }
    let ax = x.abs();
    if (1e-6..1e21).contains(&ax) {
        return format!("{}", x);
    }
    let s = format!("{:e}", x);
    let (m, e) = s.split_once('e').unwrap();
    let exp: i32 = e.parse().unwrap_or(0);
    format!("{}e{}{}", m, if exp < 0 { '-' } else { '+' }, exp.abs())
}

/// "General" number format: up to 11 significant digits, exponent when huge or tiny.
pub fn format_general(n: f64) -> String {
    if !n.is_finite() {
        return if n.is_nan() { "#NUM!".into() } else if n > 0.0 { "\u{221e}".into() } else { "-\u{221e}".into() };
    }
    if n == 0.0 {
        return "0".into();
    }
    let abs = n.abs();
    if abs >= 1e11 || abs < 1e-9 {
        let s = format!("{:.5e}", n);
        let (m, e) = s.split_once('e').unwrap();
        let exp: i32 = e.parse().unwrap_or(0);
        let mut m = m.to_string();
        if m.contains('.') {
            while m.ends_with('0') {
                m.pop();
            }
            if m.ends_with('.') {
                m.pop();
            }
        }
        return format!("{}E{}{:02}", m, if exp < 0 { '-' } else { '+' }, exp.abs());
    }
    let v = round_sig(n, 11);
    if v.abs() >= 1e-6 {
        return format!("{}", v);
    }
    let mut s = to_fixed(v, 10);
    while s.ends_with('0') {
        s.pop();
    }
    if s.ends_with('.') {
        s.pop();
    }
    s
}

/// Text that reads as a number: optional sign and `$`, thousands separators, decimals, exponent, `%`.
pub fn parse_number(s: &str) -> Option<f64> {
    let t = js_trim(s);
    let b = t.as_bytes();
    let n = b.len();
    if n == 0 {
        return None;
    }
    let mut i = 0;
    let mut out = String::with_capacity(n);
    if b[i] == b'+' || b[i] == b'-' {
        out.push(b[i] as char);
        i += 1;
    }
    if i < n && b[i] == b'$' {
        i += 1;
    }
    let mut any_digit = false;
    let ds = i;
    while i < n && b[i].is_ascii_digit() {
        i += 1;
    }
    let lead = i - ds;
    if lead > 0 {
        any_digit = true;
        out.push_str(&t[ds..i]);
        if i < n && b[i] == b',' {
            if lead > 3 {
                return None;
            }
            let mut groups = 0;
            while i + 3 < n && b[i] == b',' && b[i + 1].is_ascii_digit() && b[i + 2].is_ascii_digit() && b[i + 3].is_ascii_digit() {
                out.push_str(&t[i + 1..i + 4]);
                i += 4;
                groups += 1;
            }
            if groups == 0 || (i < n && (b[i].is_ascii_digit() || b[i] == b',')) {
                return None;
            }
        }
    }
    if i < n && b[i] == b'.' {
        out.push('.');
        i += 1;
        while i < n && b[i].is_ascii_digit() {
            out.push(b[i] as char);
            any_digit = true;
            i += 1;
        }
    }
    if i < n && (b[i] == b'e' || b[i] == b'E') {
        let mut j = i + 1;
        if j < n && (b[j] == b'+' || b[j] == b'-') {
            j += 1;
        }
        let es = j;
        while j < n && b[j].is_ascii_digit() {
            j += 1;
        }
        if j > es {
            out.push_str(&t[i..j]);
            any_digit = true;
            i = j;
        }
    }
    let pct = i < n && b[i] == b'%';
    if pct {
        i += 1;
    }
    if i != n || !any_digit {
        return None;
    }
    let v: f64 = out.parse().ok()?;
    if !v.is_finite() {
        return None;
    }
    Some(if pct { v / 100.0 } else { v })
}

pub fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

// ---------- coercion ----------

pub fn to_number(v: &Scalar) -> R<f64> {
    match v {
        Scalar::Num(n) => Ok(*n),
        Scalar::Empty => Ok(0.0),
        Scalar::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
        Scalar::Err(e) => Err(*e),
        Scalar::Str(s) => parse_number(s).ok_or(E::Value),
    }
}

pub fn to_text(v: &Scalar) -> R<Rc<str>> {
    match v {
        Scalar::Str(s) => Ok(s.clone()),
        Scalar::Empty => Ok(Rc::from("")),
        Scalar::Num(n) => Ok(Rc::from(format_general(*n))),
        Scalar::Bool(b) => Ok(Rc::from(if *b { "TRUE" } else { "FALSE" })),
        Scalar::Err(e) => Err(*e),
    }
}

pub fn to_bool(v: &Scalar) -> R<bool> {
    match v {
        Scalar::Bool(b) => Ok(*b),
        Scalar::Empty => Ok(false),
        Scalar::Num(n) => Ok(*n != 0.0),
        Scalar::Err(e) => Err(*e),
        Scalar::Str(s) => {
            let u = s.to_uppercase();
            if u == "TRUE" {
                Ok(true)
            } else if u == "FALSE" {
                Ok(false)
            } else {
                Err(E::Value)
            }
        }
    }
}

pub fn cmp_text_ci(a: &str, b: &str) -> Ordering {
    if a.is_ascii() && b.is_ascii() {
        return a.bytes().map(|c| c.to_ascii_lowercase()).cmp(b.bytes().map(|c| c.to_ascii_lowercase()));
    }
    a.chars().flat_map(char::to_lowercase).cmp(b.chars().flat_map(char::to_lowercase))
}

/// Excel's total order: numbers < text < booleans; text compares case-insensitively.
/// Returns a negative, zero or positive number.
pub fn compare(a: &Scalar, b: &Scalar) -> R<f64> {
    if let Scalar::Err(e) = a {
        return Err(*e);
    }
    if let Scalar::Err(e) = b {
        return Err(*e);
    }
    let blank_like = |other: &Scalar| match other {
        Scalar::Str(_) => Scalar::str(""),
        Scalar::Bool(_) => Scalar::Bool(false),
        _ => Scalar::Num(0.0),
    };
    let a2;
    let a = if a.is_empty() {
        a2 = blank_like(b);
        &a2
    } else {
        a
    };
    let b2;
    let b = if b.is_empty() {
        b2 = blank_like(a);
        &b2
    } else {
        b
    };
    let (ra, rb) = (a.kind(), b.kind());
    if ra != rb {
        return Ok(ra as f64 - rb as f64);
    }
    Ok(match (a, b) {
        (Scalar::Str(x), Scalar::Str(y)) => match cmp_text_ci(x, y) {
            Ordering::Less => -1.0,
            Ordering::Greater => 1.0,
            Ordering::Equal => 0.0,
        },
        (Scalar::Num(x), Scalar::Num(y)) => x - y,
        (Scalar::Bool(x), Scalar::Bool(y)) => (*x as i32 - *y as i32) as f64,
        _ => 0.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rounding_and_formatting() {
        assert_eq!(clean(0.1 + 0.2).unwrap(), 0.3);
        assert_eq!(format_general(0.1 + 0.2), "0.3");
        assert_eq!(format_general(1e21), "1E+21");
        assert_eq!(format_general(123456789012.0), "1.23457E+11");
        assert_eq!(format_general(1e-7), "0.0000001");
        assert_eq!(format_general(1e-10), "1E-10");
        assert_eq!(to_fixed(0.5, 0), "1");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(1.005, 2), "1.00");
        assert_eq!(to_fixed(-1.5, 0), "-2");
        assert_eq!(parse_number(" 1,234.5 "), Some(1234.5));
        assert_eq!(parse_number("$4.00"), Some(4.0));
        assert_eq!(parse_number("12%"), Some(0.12));
        assert_eq!(parse_number("1,23"), None);
        assert_eq!(parse_number("."), None);
        assert_eq!(parse_number("1e"), None);
    }
}
