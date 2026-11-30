//! The built-in function library; a port of `packages/engine/src/functions.ts`.
//!
//! Aggregates follow Excel's asymmetry: text and booleans inside a referenced
//! range are skipped, but the same values passed directly are coerced.

use std::rc::Rc;

use crate::dates::{days_in_month, local_ms_to_serial, parts_to_serial, serial_to_parts};
use crate::eval::{eval, scalar, scalar_at, Ctx, Matrix, Value, MAX_SPILL};
use crate::numfmt::format_value;
use crate::parser::Node;
use crate::value::*;

macro_rules! funcs {
    ($( $id:ident $name:literal $min:literal $max:literal ),* $(,)?) => {
        #[derive(Clone, Copy, PartialEq, Eq, Debug)]
        pub enum Func { $($id),* }
        pub fn lookup(name: &str) -> Option<Func> {
            match name { $($name => Some(Func::$id),)* _ => None }
        }
        /// (min, max) argument counts; -1 as max means unbounded, -1 as min means unchecked.
        fn arity(f: Func) -> (i32, i32) {
            match f { $(Func::$id => ($min, $max)),* }
        }
    };
}

funcs! {
    Sum "SUM" 1 -1, Product "PRODUCT" 1 -1, Average "AVERAGE" 1 -1, Min "MIN" 1 -1, Max "MAX" 1 -1,
    Count "COUNT" 1 -1, Counta "COUNTA" 1 -1, Countblank "COUNTBLANK" 1 1, Median "MEDIAN" 1 -1,
    Stdev "STDEV" 1 -1, Stdevp "STDEVP" 1 -1, Var "VAR" 1 -1, Varp "VARP" 1 -1,
    StdevS "STDEV.S" 1 -1, StdevP "STDEV.P" 1 -1, VarS "VAR.S" 1 -1, VarP "VAR.P" 1 -1,
    Large "LARGE" 2 2, Small "SMALL" 2 2, Sumproduct "SUMPRODUCT" 1 -1,
    Abs "ABS" 1 1, Sign "SIGN" 1 1, Sqrt "SQRT" 1 1, Power "POWER" 2 2, Exp "EXP" 1 1, Ln "LN" 1 1,
    Log10 "LOG10" 1 1, Log "LOG" 1 2, Pi "PI" 0 0, Int "INT" 1 1, Trunc "TRUNC" 1 2, Round "ROUND" 2 2,
    Roundup "ROUNDUP" 2 2, Rounddown "ROUNDDOWN" 2 2, Mod "MOD" 2 2, Floor "FLOOR" 1 2, Ceiling "CEILING" 1 2,
    Rand "RAND" -1 -1, Randbetween "RANDBETWEEN" -1 -1,
    Sumif "SUMIF" 2 3, Countif "COUNTIF" 2 2, Averageif "AVERAGEIF" 2 3, Sumifs "SUMIFS" 3 -1,
    Countifs "COUNTIFS" 2 -1, Averageifs "AVERAGEIFS" 3 -1, Maxifs "MAXIFS" 3 -1, Minifs "MINIFS" 3 -1,
    If "IF" -1 -1, Ifs "IFS" -1 -1, Iferror "IFERROR" -1 -1, Ifna "IFNA" -1 -1, Switch "SWITCH" -1 -1, Choose "CHOOSE" -1 -1,
    And "AND" 1 -1, Or "OR" 1 -1, Xor "XOR" 1 -1, Not "NOT" 1 1, True "TRUE" 0 0, False "FALSE" 0 0,
    Concat "CONCAT" 1 -1, Concatenate "CONCATENATE" 1 -1, Textjoin "TEXTJOIN" 3 -1, Len "LEN" 1 1,
    Upper "UPPER" 1 1, Lower "LOWER" 1 1, Proper "PROPER" 1 1, Trim "TRIM" 1 1, Left "LEFT" 1 2, Right "RIGHT" 1 2,
    Mid "MID" 3 3, Rept "REPT" 2 2, Exact "EXACT" 2 2, Substitute "SUBSTITUTE" 3 4, Replace "REPLACE" 4 4,
    Find "FIND" 2 3, Search "SEARCH" 2 3, ValueFn "VALUE" 1 1, Text "TEXT" 2 2, T "T" 1 1, N "N" 1 1,
    Row "ROW" 0 1, Column "COLUMN" 0 1, Rows "ROWS" 1 1, Columns "COLUMNS" 1 1, Index "INDEX" 2 3, Match "MATCH" 2 3,
    Vlookup "VLOOKUP" 3 4, Hlookup "HLOOKUP" 3 4, Xlookup "XLOOKUP" 3 6,
    Arrayformula "ARRAYFORMULA" 1 1, Sequence "SEQUENCE" 1 4, Transpose "TRANSPOSE" 1 1, Filter "FILTER" 2 3,
    Sort "SORT" 1 4, Unique "UNIQUE" 1 3, Countunique "COUNTUNIQUE" 1 -1,
    Sin "SIN" 1 1, Cos "COS" 1 1, Tan "TAN" 1 1, Atan "ATAN" 1 1, Sinh "SINH" 1 1, Cosh "COSH" 1 1, Tanh "TANH" 1 1,
    Radians "RADIANS" 1 1, Degrees "DEGREES" 1 1, Asin "ASIN" 1 1, Acos "ACOS" 1 1, Atan2 "ATAN2" 2 2,
    Quotient "QUOTIENT" 2 2, Gcd "GCD" 1 -1, Lcm "LCM" 1 -1, Fact "FACT" 1 1, Combin "COMBIN" 2 2, Mround "MROUND" 2 2,
    Even "EVEN" 1 1, Odd "ODD" 1 1, Sumsq "SUMSQ" 1 -1, Iseven "ISEVEN" 1 1, Isodd "ISODD" 1 1,
    Mode "MODE" 1 -1, ModeSngl "MODE.SNGL" 1 -1, Rank "RANK" 2 3, RankEq "RANK.EQ" 2 3,
    Percentile "PERCENTILE" 2 2, PercentileInc "PERCENTILE.INC" 2 2, Quartile "QUARTILE" 2 2, QuartileInc "QUARTILE.INC" 2 2,
    Avedev "AVEDEV" 1 -1, Geomean "GEOMEAN" 1 -1,
    Char "CHAR" 1 1, Code "CODE" 1 1, Unichar "UNICHAR" 1 1, Unicode "UNICODE" 1 1, Clean "CLEAN" 1 1, Join "JOIN" 2 -1, Split "SPLIT" 2 4,
    Weeknum "WEEKNUM" 1 2, Isoweeknum "ISOWEEKNUM" 1 1, Networkdays "NETWORKDAYS" 2 3, Workday "WORKDAY" 2 3,
    Pmt "PMT" 3 5, Fv "FV" 3 5, Pv "PV" 3 5, Npv "NPV" 2 -1, Subtotal "SUBTOTAL" 2 -1,
    Now "NOW" -1 -1, Today "TODAY" -1 -1, Date "DATE" 3 3, Time "TIME" 3 3, Year "YEAR" 1 1, Month "MONTH" 1 1,
    Day "DAY" 1 1, Hour "HOUR" 1 1, Minute "MINUTE" 1 1, Second "SECOND" 1 1, Weekday "WEEKDAY" 1 2, Days "DAYS" 2 2,
    Edate "EDATE" 2 2, Eomonth "EOMONTH" 2 2, Datedif "DATEDIF" 3 3,
    Isblank "ISBLANK" -1 -1, Isnumber "ISNUMBER" -1 -1, Istext "ISTEXT" -1 -1, Isnontext "ISNONTEXT" -1 -1,
    Islogical "ISLOGICAL" -1 -1, Iserror "ISERROR" -1 -1, Iserr "ISERR" -1 -1, Isna "ISNA" -1 -1, Na "NA" 0 0,
}

pub fn is_volatile(f: Func) -> bool {
    matches!(f, Func::Rand | Func::Randbetween | Func::Now | Func::Today)
}

/// Functions whose result depends on which rows are hidden.
pub fn watches_visibility(f: Func) -> bool {
    matches!(f, Func::Subtotal)
}

// ---------- host clock and randomness ----------

// Naming the import module makes these WebAssembly imports on every toolchain; without it,
// recent linkers treat them as undefined symbols.
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn host_random() -> f64;
    fn host_now_ms() -> f64;
    fn host_tz_offset_min() -> f64;
}

#[cfg(target_arch = "wasm32")]
fn random() -> f64 {
    unsafe { host_random() }
}
#[cfg(target_arch = "wasm32")]
fn local_now_ms() -> f64 {
    unsafe { host_now_ms() - host_tz_offset_min() * 60_000.0 }
}
#[cfg(not(target_arch = "wasm32"))]
fn random() -> f64 {
    0.5
}
#[cfg(not(target_arch = "wasm32"))]
fn local_now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

// ---------- argument helpers ----------

fn s(v: Scalar) -> R<Value> {
    Ok(Value::S(v))
}
fn n(v: f64) -> R<Value> {
    Ok(Value::S(Scalar::Num(v)))
}
fn b(v: bool) -> R<Value> {
    Ok(Value::S(Scalar::Bool(v)))
}
fn t(v: impl AsRef<str>) -> R<Value> {
    Ok(Value::S(Scalar::Str(Rc::from(v.as_ref()))))
}

/// Missing argument is an error; an explicit empty one counts as 0.
fn num(a: &[Value], i: usize, ctx: &Ctx) -> R<f64> {
    match a.get(i) {
        None => Err(E::Value),
        Some(v) => to_number(&scalar(v, ctx.eng)),
    }
}
/// Missing or explicitly empty argument takes the default.
fn num_or(a: &[Value], i: usize, dflt: f64, ctx: &Ctx) -> R<f64> {
    match a.get(i) {
        None | Some(Value::S(Scalar::Empty)) => Ok(dflt),
        Some(v) => to_number(&scalar(v, ctx.eng)),
    }
}
fn text(a: &[Value], i: usize, ctx: &Ctx) -> R<Rc<str>> {
    match a.get(i) {
        None => Ok(Rc::from("")),
        Some(v) => to_text(&scalar(v, ctx.eng)),
    }
}
fn boolean(a: &[Value], i: usize, dflt: bool, ctx: &Ctx) -> R<bool> {
    match a.get(i) {
        None | Some(Value::S(Scalar::Empty)) => Ok(dflt),
        Some(v) => to_bool(&scalar(v, ctx.eng)),
    }
}
fn matrix(v: Option<&Value>) -> Matrix {
    match v {
        Some(Value::M(m)) => m.clone(),
        Some(Value::S(x)) => Matrix::of(vec![vec![x.clone()]]),
        None => Matrix::of(vec![vec![Scalar::Empty]]),
    }
}
fn arg_scalar(a: &[Value], i: usize, ctx: &Ctx) -> Scalar {
    a.get(i).map_or(Scalar::Empty, |v| scalar(v, ctx.eng))
}

fn each_scalar(v: &Value, ctx: &Ctx, f: &mut dyn FnMut(&Scalar, bool) -> R<()>) -> R<()> {
    match v {
        Value::M(m) => m.each(ctx.eng, &mut |x| f(x, true)),
        Value::S(x) => f(x, false),
    }
}

fn numbers(args: &[Value], ctx: &Ctx) -> R<Vec<f64>> {
    let mut out = Vec::new();
    for a in args {
        each_scalar(a, ctx, &mut |x, from_range| {
            match x {
                Scalar::Err(e) => return Err(*e),
                Scalar::Num(v) => out.push(*v),
                Scalar::Empty => {}
                other => {
                    if !from_range {
                        out.push(to_number(other)?)
                    }
                }
            }
            Ok(())
        })?;
    }
    Ok(out)
}

/// Kahan summation keeps long columns of decimals from drifting.
fn sum(xs: &[f64]) -> R<f64> {
    let (mut total, mut comp) = (0.0f64, 0.0f64);
    for &x in xs {
        let y = x - comp;
        let t = total + y;
        comp = t - total - y;
        total = t;
    }
    clean(total)
}

fn variance(xs: &[f64], sample: bool) -> R<f64> {
    let count = xs.len();
    if count < if sample { 2 } else { 1 } {
        return Err(E::Div0);
    }
    let mean = sum(xs)? / count as f64;
    let ss = xs.iter().fold(0.0, |a, x| a + (x - mean) * (x - mean));
    Ok(ss / if sample { count as f64 - 1.0 } else { count as f64 })
}

#[derive(Clone, Copy)]
enum Mode {
    Half,
    Up,
    Down,
}

fn round_to(x: f64, digits: f64, mode: Mode) -> R<f64> {
    let f = pow10(digits.trunc());
    let scaled = round_sig(x.abs() * f, 15);
    let r = match mode {
        Mode::Half => js_round(scaled),
        Mode::Up => scaled.ceil(),
        Mode::Down => scaled.floor(),
    };
    let sign = if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x };
    clean(sign * r / f)
}

// ---------- wildcards and criteria ----------

enum Glob {
    Lit(char),
    One,
    Many,
}

/// Case folding as a JavaScript case-insensitive regex does it: by simple upper-casing.
fn fold(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_uppercase();
    }
    let mut u = c.to_uppercase();
    match (u.next(), u.next()) {
        (Some(x), None) if !x.is_ascii() => x,
        _ => c,
    }
}

fn glob(pattern: &str) -> Vec<Glob> {
    let p: Vec<char> = pattern.chars().collect();
    let mut out = Vec::with_capacity(p.len());
    let mut i = 0;
    while i < p.len() {
        match p[i] {
            '~' if i + 1 < p.len() => {
                i += 1;
                out.push(Glob::Lit(fold(p[i])));
            }
            '*' => out.push(Glob::Many),
            '?' => out.push(Glob::One),
            c => out.push(Glob::Lit(fold(c))),
        }
        i += 1;
    }
    out
}

/// Does the pattern match starting at `text[0]`? With `whole`, it must consume all of `text`.
fn glob_match(p: &[Glob], text: &[char], whole: bool) -> bool {
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star: Option<(usize, usize)> = None;
    loop {
        if pi == p.len() && (!whole || ti == text.len()) {
            return true;
        }
        let step = match p.get(pi) {
            Some(Glob::Many) => {
                star = Some((pi, ti));
                pi += 1;
                continue;
            }
            Some(Glob::One) => ti < text.len(),
            Some(Glob::Lit(c)) => ti < text.len() && fold(text[ti]) == *c,
            None => false,
        };
        if step {
            pi += 1;
            ti += 1;
        } else if let Some((sp, st)) = star {
            if st >= text.len() {
                return false;
            }
            star = Some((sp, st + 1));
            pi = sp + 1;
            ti = st + 1;
        } else {
            return false;
        }
    }
}

fn glob_full(p: &[Glob], text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    glob_match(p, &chars, true)
}

#[derive(Clone, Copy)]
enum Cmp {
    Lt,
    Gt,
    Le,
    Ge,
}

impl Cmp {
    fn test(self, d: f64) -> bool {
        match self {
            Cmp::Lt => d < 0.0,
            Cmp::Gt => d > 0.0,
            Cmp::Le => d <= 0.0,
            Cmp::Ge => d >= 0.0,
        }
    }
}

/// A compiled SUMIF-style criterion (">5", "a*", 3).
enum Crit {
    Never,
    Num(f64),
    Bool(bool),
    EqNum(f64, bool),
    EqBool(bool, bool),
    EqEmpty(bool),
    EqGlob(Vec<Glob>, bool),
    CmpNum(Cmp, f64),
    CmpText(Cmp, Rc<str>),
}

fn criterion(c: &Scalar) -> Crit {
    let text = match c {
        Scalar::Num(v) => return Crit::Num(*v),
        Scalar::Bool(v) => return Crit::Bool(*v),
        Scalar::Str(t) => t,
        _ => return Crit::Never,
    };
    let (op, rhs) = ["<=", ">=", "<>", "<", ">", "="].iter().find_map(|o| text.strip_prefix(o).map(|rest| (*o, rest))).unwrap_or(("=", text));
    let rhs_num = parse_number(rhs);
    if op == "=" || op == "<>" {
        let want = op == "=";
        if let Some(v) = rhs_num {
            return Crit::EqNum(v, want);
        }
        if rhs.eq_ignore_ascii_case("true") || rhs.eq_ignore_ascii_case("false") {
            return Crit::EqBool(rhs.eq_ignore_ascii_case("true"), want);
        }
        if rhs.is_empty() {
            return Crit::EqEmpty(want);
        }
        return Crit::EqGlob(glob(rhs), want);
    }
    let cmp = match op {
        "<" => Cmp::Lt,
        ">" => Cmp::Gt,
        "<=" => Cmp::Le,
        _ => Cmp::Ge,
    };
    match rhs_num {
        Some(v) => Crit::CmpNum(cmp, v),
        None => Crit::CmpText(cmp, Rc::from(rhs)),
    }
}

impl Crit {
    fn test(&self, v: &Scalar) -> bool {
        match self {
            Crit::Never => false,
            Crit::Num(c) => matches!(v, Scalar::Num(x) if x == c),
            Crit::Bool(c) => matches!(v, Scalar::Bool(x) if x == c),
            Crit::EqNum(c, want) => {
                !v.is_err()
                    && match v {
                        Scalar::Num(x) => x == c,
                        Scalar::Str(t) => parse_number(t) == Some(*c),
                        _ => false,
                    } == *want
            }
            Crit::EqBool(c, want) => !v.is_err() && matches!(v, Scalar::Bool(x) if x == c) == *want,
            Crit::EqEmpty(want) => {
                !v.is_err()
                    && match v {
                        Scalar::Empty => true,
                        Scalar::Str(t) => t.is_empty(),
                        _ => false,
                    } == *want
            }
            Crit::EqGlob(p, want) => !v.is_err() && matches!(v, Scalar::Str(t) if glob_full(p, t)) == *want,
            Crit::CmpNum(cmp, c) => matches!(v, Scalar::Num(x) if cmp.test(x - c)),
            Crit::CmpText(cmp, c) => matches!(v, Scalar::Str(t) if cmp.test(match cmp_text_ci(t, c) {
                std::cmp::Ordering::Less => -1.0,
                std::cmp::Ordering::Greater => 1.0,
                std::cmp::Ordering::Equal => 0.0,
            })),
        }
    }
}

struct Tests {
    rows: usize,
    cols: usize,
    tests: Vec<(Matrix, Crit)>,
}

/// The range/criterion pairs of a conditional aggregate; the first range sets the shape.
fn tests(pairs: &[Value], ctx: &Ctx) -> Tests {
    let first = matrix(pairs.first());
    let mut tests = Vec::new();
    let mut i = 0;
    while i + 1 < pairs.len() {
        tests.push((matrix(pairs.get(i)), criterion(&scalar(&pairs[i + 1], ctx.eng))));
        i += 2;
    }
    Tests { rows: first.rows(), cols: first.cols(), tests }
}

impl Tests {
    fn hit(&self, ctx: &Ctx, r: usize, c: usize) -> bool {
        self.tests.iter().all(|(m, p)| p.test(&m.get(ctx.eng, r, c)))
    }
    fn count(&self, ctx: &Ctx) -> f64 {
        let mut k = 0.0;
        for r in 0..self.rows {
            for c in 0..self.cols {
                if self.hit(ctx, r, c) {
                    k += 1.0;
                }
            }
        }
        k
    }
}

fn conditional(values: &Matrix, pairs: &[Value], ctx: &Ctx) -> R<Vec<f64>> {
    let t = tests(pairs, ctx);
    let mut out = Vec::new();
    for r in 0..t.rows {
        for c in 0..t.cols {
            if !t.hit(ctx, r, c) {
                continue;
            }
            match values.get(ctx.eng, r, c) {
                Scalar::Err(e) => return Err(e),
                Scalar::Num(v) => out.push(v),
                _ => {}
            }
        }
    }
    Ok(out)
}

// ---------- lookup ----------

fn same_and_equal(v: &Scalar, needle: &Scalar) -> bool {
    !v.is_empty() && !v.is_err() && v.kind() == needle.kind() && v.kind() != 3 && compare(v, needle) == Ok(0.0)
}

/// Position of `needle` in a one-dimensional lookup vector.
fn lookup_index(needle: &Scalar, vec: &[Scalar], mode: f64) -> R<Option<usize>> {
    if let Scalar::Err(e) = needle {
        return Err(*e);
    }
    if mode == 0.0 {
        if let Scalar::Str(t) = needle {
            if t.contains('*') || t.contains('?') {
                let p = glob(t);
                return Ok(vec.iter().position(|v| matches!(v, Scalar::Str(x) if glob_full(&p, x))));
            }
        }
        return Ok(vec.iter().position(|v| same_and_equal(v, needle)));
    }
    // Approximate match: last element <= needle (mode > 0) or >= needle (mode < 0), same type only.
    let mut best = None;
    for (i, v) in vec.iter().enumerate() {
        if v.is_empty() || v.is_err() || v.kind() != needle.kind() {
            continue;
        }
        let d = compare(v, needle)?;
        if if mode > 0.0 { d <= 0.0 } else { d >= 0.0 } {
            best = Some(i);
        } else if mode > 0.0 {
            break;
        }
    }
    Ok(best)
}

fn vector(m: &Matrix, ctx: &Ctx) -> Vec<Scalar> {
    if m.cols() == 1 {
        (0..m.rows()).map(|r| m.get(ctx.eng, r, 0)).collect()
    } else {
        (0..m.cols()).map(|c| m.get(ctx.eng, 0, c)).collect()
    }
}

/// Index into a matrix with a JavaScript number: a fractional index finds nothing.
fn get_f(m: &Matrix, ctx: &Ctx, r: f64, c: f64) -> Scalar {
    if r < 0.0 || c < 0.0 || r.fract() != 0.0 || c.fract() != 0.0 {
        return Scalar::Empty;
    }
    m.get(ctx.eng, r as usize, c as usize)
}

// ---------- text on UTF-16 code units, as JavaScript strings behave ----------

fn u16s(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn from16(v: &[u16]) -> String {
    String::from_utf16_lossy(v)
}
/// `ToIntegerOrInfinity` then the relative-index clamp of `String.prototype.slice`.
fn rel(len: usize, x: f64) -> usize {
    let x = if x.is_nan() { 0.0 } else { x.trunc() };
    if x < 0.0 {
        (len as f64 + x).max(0.0) as usize
    } else {
        x.min(len as f64) as usize
    }
}
fn js_slice(v: &[u16], start: f64, end: Option<f64>) -> &[u16] {
    let a = rel(v.len(), start);
    let z = end.map_or(v.len(), |e| rel(v.len(), e));
    if a >= z {
        &[]
    } else {
        &v[a..z]
    }
}
fn index_of(hay: &[u16], needle: &[u16], from: f64) -> Option<usize> {
    let start = if from.is_nan() { 0 } else { from.trunc().clamp(0.0, hay.len() as f64) as usize };
    if needle.is_empty() {
        return Some(start);
    }
    if needle.len() > hay.len() {
        return None;
    }
    (start..=hay.len() - needle.len()).find(|&i| hay[i..i + needle.len()] == *needle)
}

// ---------- dispatch ----------

fn ev(node: &Option<Node>, ctx: &Ctx) -> R<Value> {
    match node {
        Some(nd) => eval(nd, ctx),
        None => Ok(Value::S(Scalar::Empty)),
    }
}
fn ev_at(args: &[Option<Node>], i: usize, ctx: &Ctx) -> R<Value> {
    match args.get(i) {
        Some(a) => ev(a, ctx),
        None => Ok(Value::S(Scalar::Empty)),
    }
}

/// A name for a value under which equal values (text regardless of case, 0 and -0) coincide.
fn unique_key(v: &Scalar, k: &mut String) {
    match v {
        Scalar::Empty => k.push('e'),
        Scalar::Num(x) => {
            k.push('n');
            k.push_str(&format!("{:x}", (x + 0.0).to_bits()));
        }
        Scalar::Str(x) => {
            k.push('s');
            k.push_str(&x.to_lowercase());
        }
        Scalar::Bool(x) => k.push_str(if *x { "bt" } else { "bf" }),
        Scalar::Err(e) => {
            k.push('x');
            k.push_str(e.text());
        }
    }
}

pub fn call(f: Option<Func>, args: &[Option<Node>], ctx: &Ctx) -> R<Value> {
    let f = f.ok_or(E::Name)?;
    if let Some(out) = lazy(f, args, ctx) {
        return out;
    }
    let mut vals = Vec::with_capacity(args.len());
    for a in args {
        vals.push(ev(a, ctx)?);
    }
    let (min, max) = arity(f);
    if min >= 0 && ((vals.len() as i32) < min || (max >= 0 && vals.len() as i32 > max)) {
        return Err(E::Value);
    }
    eager(f, &vals, ctx)
}

/// Functions that decide which arguments to evaluate.
fn lazy(f: Func, a: &[Option<Node>], ctx: &Ctx) -> Option<R<Value>> {
    Some(match f {
        Func::If => (|| {
            if to_bool(&scalar_at(&ev_at(a, 0, ctx)?, ctx))? {
                if a.len() > 1 {
                    ev(&a[1], ctx)
                } else {
                    b(true)
                }
            } else if a.len() > 2 {
                ev(&a[2], ctx)
            } else {
                b(false)
            }
        })(),
        Func::Ifs => (|| {
            let mut i = 0;
            while i + 1 < a.len() {
                if to_bool(&scalar_at(&ev(&a[i], ctx)?, ctx))? {
                    return ev(&a[i + 1], ctx);
                }
                i += 2;
            }
            Err(E::NA)
        })(),
        Func::Iferror | Func::Ifna => {
            let catches = |e: E| f == Func::Iferror || e == E::NA;
            match ev_at(a, 0, ctx).map(|v| scalar_at(&v, ctx)) {
                Ok(Scalar::Err(e)) if catches(e) => ev_at(a, 1, ctx),
                Ok(v) => s(v),
                Err(e) if catches(e) => ev_at(a, 1, ctx),
                Err(e) => Err(e),
            }
        }
        Func::Switch => (|| {
            let subject = scalar_at(&ev_at(a, 0, ctx)?, ctx);
            let mut i = 1;
            while i + 1 < a.len() {
                if compare(&subject, &scalar_at(&ev(&a[i], ctx)?, ctx))? == 0.0 {
                    return ev(&a[i + 1], ctx);
                }
                i += 2;
            }
            if i < a.len() {
                ev(&a[i], ctx)
            } else {
                Err(E::NA)
            }
        })(),
        Func::Choose => (|| {
            let i = to_number(&scalar_at(&ev_at(a, 0, ctx)?, ctx))?.trunc();
            if i < 1.0 || i >= a.len() as f64 {
                return Err(E::Value);
            }
            ev(&a[i as usize], ctx)
        })(),
        Func::Iserror | Func::Iserr | Func::Isna => {
            let pred = |e: E| match f {
                Func::Iserror => true,
                Func::Iserr => e != E::NA,
                _ => e == E::NA,
            };
            match ev_at(a, 0, ctx).map(|v| scalar_at(&v, ctx)) {
                Ok(Scalar::Err(e)) => b(pred(e)),
                Ok(_) => b(false),
                Err(e) => b(pred(e)),
            }
        }
        // ROW and COLUMN ask where a reference is, not what it holds.
        Func::Row | Func::Column => match a {
            [Some(Node::Cell { row, col, .. })] => n((if f == Func::Row { *row } else { *col }) as f64 + 1.0),
            _ => return None,
        },
        _ => return None,
    })
}

#[inline(never)]
fn eager(f: Func, a: &[Value], ctx: &Ctx) -> R<Value> {
    let eng = ctx.eng;
    let d1904 = eng.date1904;
    match f {
        // --- math & statistics
        Func::Sum => n(sum(&numbers(a, ctx)?)?),
        Func::Product => n(clean(numbers(a, ctx)?.iter().product())?),
        Func::Average => {
            let xs = numbers(a, ctx)?;
            if xs.is_empty() {
                return Err(E::Div0);
            }
            n(clean(sum(&xs)? / xs.len() as f64)?)
        }
        Func::Min => {
            let xs = numbers(a, ctx)?;
            n(xs.iter().copied().reduce(|m, x| if x < m { x } else { m }).unwrap_or(0.0))
        }
        Func::Max => {
            let xs = numbers(a, ctx)?;
            n(xs.iter().copied().reduce(|m, x| if x > m { x } else { m }).unwrap_or(0.0))
        }
        Func::Count => {
            let mut k = 0.0;
            for v in a {
                each_scalar(v, ctx, &mut |x, from_range| {
                    match x {
                        Scalar::Num(_) => k += 1.0,
                        Scalar::Str(t) if !from_range && parse_number(t).is_some() => k += 1.0,
                        _ => {}
                    }
                    Ok(())
                })?;
            }
            n(k)
        }
        Func::Counta => {
            let mut k = 0.0;
            for v in a {
                each_scalar(v, ctx, &mut |x, _| {
                    if !x.is_empty() {
                        k += 1.0;
                    }
                    Ok(())
                })?;
            }
            n(k)
        }
        Func::Countblank => {
            let m = matrix(a.first());
            let mut filled = 0.0;
            m.each(eng, &mut |x| {
                if !matches!(x, Scalar::Str(t) if t.is_empty()) {
                    filled += 1.0;
                }
                Ok(())
            })?;
            n(m.rows() as f64 * m.cols() as f64 - filled)
        }
        Func::Median => {
            let mut xs = numbers(a, ctx)?;
            if xs.is_empty() {
                return Err(E::Num);
            }
            xs.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
            let mid = xs.len() / 2;
            n(if xs.len() % 2 == 1 { xs[mid] } else { (xs[mid - 1] + xs[mid]) / 2.0 })
        }
        Func::Stdev | Func::StdevS => n(variance(&numbers(a, ctx)?, true)?.sqrt()),
        Func::Stdevp | Func::StdevP => n(variance(&numbers(a, ctx)?, false)?.sqrt()),
        Func::Var | Func::VarS => n(variance(&numbers(a, ctx)?, true)?),
        Func::Varp | Func::VarP => n(variance(&numbers(a, ctx)?, false)?),
        Func::Large | Func::Small => {
            let mut xs = numbers(&a[..1], ctx)?;
            xs.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
            if f == Func::Large {
                xs.reverse();
            }
            let k = num(a, 1, ctx)?;
            if k.fract() != 0.0 || k < 1.0 || k > xs.len() as f64 {
                return Err(E::Num);
            }
            n(xs[k as usize - 1])
        }
        Func::Sumproduct => {
            let ms: Vec<Matrix> = a.iter().map(|v| matrix(Some(v))).collect();
            let (rows, cols) = (ms[0].rows(), ms[0].cols());
            if ms.iter().any(|m| m.rows() != rows || m.cols() != cols) {
                return Err(E::Value);
            }
            let mut total = 0.0;
            for r in 0..rows {
                for c in 0..cols {
                    let mut p = 1.0;
                    for m in &ms {
                        p *= match m.get(eng, r, c) {
                            Scalar::Err(e) => return Err(e),
                            Scalar::Num(v) => v,
                            Scalar::Bool(v) if ms.len() == 1 => v as i32 as f64,
                            _ => 0.0,
                        };
                    }
                    total += p;
                }
            }
            n(clean(total)?)
        }
        Func::Abs => n(num(a, 0, ctx)?.abs()),
        Func::Sign => {
            let x = num(a, 0, ctx)?;
            n(if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x })
        }
        Func::Sqrt => {
            let x = num(a, 0, ctx)?;
            if x < 0.0 {
                return Err(E::Num);
            }
            n(x.sqrt())
        }
        Func::Power => n(clean(js_pow(num(a, 0, ctx)?, num(a, 1, ctx)?))?),
        Func::Exp => n(clean(num(a, 0, ctx)?.exp())?),
        Func::Ln => {
            let x = num(a, 0, ctx)?;
            if x <= 0.0 {
                return Err(E::Num);
            }
            n(x.ln())
        }
        Func::Log10 => {
            let x = num(a, 0, ctx)?;
            if x <= 0.0 {
                return Err(E::Num);
            }
            n(clean(x.log10())?)
        }
        Func::Log => {
            let x = num(a, 0, ctx)?;
            if x <= 0.0 {
                return Err(E::Num);
            }
            n(clean(x.ln() / num_or(a, 1, 10.0, ctx)?.ln())?)
        }
        Func::Pi => n(std::f64::consts::PI),
        Func::Int => n(num(a, 0, ctx)?.floor()),
        Func::Trunc => n(round_to(num(a, 0, ctx)?, num_or(a, 1, 0.0, ctx)?, Mode::Down)?),
        Func::Round => n(round_to(num(a, 0, ctx)?, num(a, 1, ctx)?, Mode::Half)?),
        Func::Roundup => n(round_to(num(a, 0, ctx)?, num(a, 1, ctx)?, Mode::Up)?),
        Func::Rounddown => n(round_to(num(a, 0, ctx)?, num(a, 1, ctx)?, Mode::Down)?),
        Func::Mod => {
            let d = num(a, 1, ctx)?;
            if d == 0.0 {
                return Err(E::Div0);
            }
            let x = num(a, 0, ctx)?;
            n(clean(x - d * (x / d).floor())?)
        }
        Func::Floor | Func::Ceiling => {
            let step = num_or(a, 1, 1.0, ctx)?;
            if step == 0.0 {
                return n(0.0);
            }
            let q = round_sig(num(a, 0, ctx)? / step, 15);
            n(clean(if f == Func::Floor { q.floor() } else { q.ceil() } * step)?)
        }
        Func::Rand => n(random()),
        Func::Randbetween => {
            let lo = num(a, 0, ctx)?.ceil();
            let hi = num(a, 1, ctx)?.floor();
            if lo > hi {
                return Err(E::Num);
            }
            n(lo + (random() * (hi - lo + 1.0)).floor())
        }

        // --- conditional aggregates
        Func::Sumif | Func::Averageif => {
            let values = match a.get(2) {
                None | Some(Value::S(Scalar::Empty)) => matrix(a.first()),
                v => matrix(v),
            };
            let xs = conditional(&values, &a[..2], ctx)?;
            if f == Func::Sumif {
                n(sum(&xs)?)
            } else if xs.is_empty() {
                Err(E::Div0)
            } else {
                n(clean(sum(&xs)? / xs.len() as f64)?)
            }
        }
        Func::Countif | Func::Countifs => n(tests(a, ctx).count(ctx)),
        Func::Sumifs => n(sum(&conditional(&matrix(a.first()), &a[1..], ctx)?)?),
        Func::Averageifs => {
            let xs = conditional(&matrix(a.first()), &a[1..], ctx)?;
            if xs.is_empty() {
                return Err(E::Div0);
            }
            n(clean(sum(&xs)? / xs.len() as f64)?)
        }
        // No match yields 0, as in Excel.
        Func::Maxifs => n(conditional(&matrix(a.first()), &a[1..], ctx)?.into_iter().reduce(f64::max).unwrap_or(0.0)),
        Func::Minifs => {
            let xs = conditional(&matrix(a.first()), &a[1..], ctx)?;
            n(xs.into_iter().reduce(f64::min).unwrap_or(0.0))
        }

        // --- logical
        Func::And | Func::Or | Func::Xor => {
            let mut bs = Vec::new();
            for v in a {
                each_scalar(v, ctx, &mut |x, from_range| {
                    if let Scalar::Err(e) = x {
                        return Err(*e);
                    }
                    if if from_range { matches!(x, Scalar::Bool(_) | Scalar::Num(_)) } else { !x.is_empty() } {
                        bs.push(to_bool(x)?);
                    }
                    Ok(())
                })?;
            }
            if bs.is_empty() {
                return Err(E::Value);
            }
            b(match f {
                Func::And => bs.iter().all(|x| *x),
                Func::Or => bs.iter().any(|x| *x),
                _ => bs.iter().filter(|x| **x).count() % 2 == 1,
            })
        }
        Func::Not => b(!boolean(a, 0, false, ctx)?),
        Func::True => b(true),
        Func::False => b(false),

        // --- text
        Func::Concat | Func::Concatenate => {
            let mut out = String::new();
            for v in a {
                each_scalar(v, ctx, &mut |x, _| {
                    out.push_str(&to_text(x)?);
                    Ok(())
                })?;
            }
            t(out)
        }
        Func::Textjoin => {
            let sep = text(a, 0, ctx)?;
            let skip_empty = boolean(a, 1, false, ctx)?;
            let mut parts: Vec<Rc<str>> = Vec::new();
            for v in &a[2..] {
                match v {
                    Value::M(m) => {
                        for row in m.to_array(eng) {
                            for x in row {
                                parts.push(to_text(&x)?);
                            }
                        }
                    }
                    Value::S(x) => parts.push(to_text(x)?),
                }
            }
            let kept: Vec<&str> = parts.iter().map(|p| &**p).filter(|p| !skip_empty || !p.is_empty()).collect();
            t(kept.join(&sep))
        }
        Func::Len => n(text(a, 0, ctx)?.encode_utf16().count() as f64),
        Func::Upper => t(text(a, 0, ctx)?.to_uppercase()),
        Func::Lower => t(text(a, 0, ctx)?.to_lowercase()),
        Func::Proper => {
            let lower = text(a, 0, ctx)?.to_lowercase();
            let mut out = String::with_capacity(lower.len());
            let mut after_letter = false;
            for c in lower.chars() {
                let is_letter = c.is_ascii_lowercase();
                out.push(if is_letter && !after_letter { c.to_ascii_uppercase() } else { c });
                after_letter = is_letter;
            }
            t(out)
        }
        Func::Trim => {
            let src = text(a, 0, ctx)?;
            let mut out = String::with_capacity(src.len());
            let mut prev_space = false;
            for c in src.chars() {
                if c == ' ' && prev_space {
                    continue;
                }
                prev_space = c == ' ';
                out.push(c);
            }
            let out = out.strip_prefix(' ').unwrap_or(&out);
            t(out.strip_suffix(' ').unwrap_or(out))
        }
        Func::Left => {
            let v = u16s(&text(a, 0, ctx)?);
            t(from16(js_slice(&v, 0.0, Some(num_or(a, 1, 1.0, ctx)?.trunc().max(0.0)))))
        }
        Func::Right => {
            let k = num_or(a, 1, 1.0, ctx)?.trunc().max(0.0);
            if k == 0.0 {
                return t("");
            }
            let v = u16s(&text(a, 0, ctx)?);
            t(from16(js_slice(&v, -k, None)))
        }
        Func::Mid => {
            let start = num(a, 1, ctx)?;
            let len = num(a, 2, ctx)?;
            if start < 1.0 || len < 0.0 {
                return Err(E::Value);
            }
            let v = u16s(&text(a, 0, ctx)?);
            let from = ((start - 1.0).trunc()).min(v.len() as f64) as usize;
            let count = len.trunc().min((v.len() - from) as f64) as usize;
            t(from16(&v[from..from + count]))
        }
        Func::Rept => {
            let src = text(a, 0, ctx)?;
            let count = num(a, 1, ctx)?.clamp(0.0, 32767.0).trunc() as usize;
            if src.len().saturating_mul(count) > 64 << 20 {
                return Err(E::Value);
            }
            t(src.repeat(count))
        }
        Func::Exact => b(text(a, 0, ctx)? == text(a, 1, ctx)?),
        Func::Substitute => {
            let src = text(a, 0, ctx)?;
            let from = text(a, 1, ctx)?;
            let to = text(a, 2, ctx)?;
            if from.is_empty() {
                return t(src);
            }
            if a.len() < 4 {
                return t(src.replace(&*from, &to));
            }
            let nth = num(a, 3, ctx)?;
            let (h, nd, rep) = (u16s(&src), u16s(&from), u16s(&to));
            let mut idx: f64 = -1.0;
            let mut i = 0.0;
            while i < nth {
                match index_of(&h, &nd, idx + 1.0) {
                    Some(p) => idx = p as f64,
                    None => return t(src),
                }
                i += 1.0;
            }
            let mut out = js_slice(&h, 0.0, Some(idx)).to_vec();
            out.extend_from_slice(&rep);
            out.extend_from_slice(js_slice(&h, idx + nd.len() as f64, None));
            t(from16(&out))
        }
        Func::Replace => {
            let h = u16s(&text(a, 0, ctx)?);
            let start = num(a, 1, ctx)? - 1.0;
            let with = text(a, 3, ctx)?;
            let mut out = js_slice(&h, 0.0, Some(start)).to_vec();
            out.extend(with.encode_utf16());
            out.extend_from_slice(js_slice(&h, start + num(a, 2, ctx)?, None));
            t(from16(&out))
        }
        Func::Find => {
            let h = u16s(&text(a, 1, ctx)?);
            let nd = u16s(&text(a, 0, ctx)?);
            match index_of(&h, &nd, num_or(a, 2, 1.0, ctx)? - 1.0) {
                Some(i) => n(i as f64 + 1.0),
                None => Err(E::Value),
            }
        }
        Func::Search => {
            let start = num_or(a, 2, 1.0, ctx)? - 1.0;
            let p = glob(&text(a, 0, ctx)?);
            let h = u16s(&text(a, 1, ctx)?);
            let tail = js_slice(&h, start, None);
            let hay: Vec<char> = char::decode_utf16(tail.iter().copied()).map(|c| c.unwrap_or('\u{fffd}')).collect();
            // Offsets are reported in UTF-16 units, as JavaScript counts them.
            let mut units = 0usize;
            for i in 0..=hay.len() {
                if glob_match(&p, &hay[i..], false) {
                    return n(units as f64 + start + 1.0);
                }
                if i < hay.len() {
                    units += hay[i].len_utf16();
                }
            }
            Err(E::Value)
        }
        Func::ValueFn => n(num(a, 0, ctx)?),
        Func::Text => {
            let v = arg_scalar(a, 0, ctx);
            let code = text(a, 1, ctx)?;
            t(format_value(&v, &code, d1904))
        }
        Func::T => match arg_scalar(a, 0, ctx) {
            Scalar::Str(x) => s(Scalar::Str(x)),
            _ => t(""),
        },
        Func::N => match arg_scalar(a, 0, ctx) {
            Scalar::Num(v) => n(v),
            Scalar::Bool(true) => n(1.0),
            Scalar::Err(e) => s(Scalar::Err(e)),
            _ => n(0.0),
        },

        // --- lookup & reference
        Func::Row => n(match a.first() {
            Some(Value::M(m)) if m.origin().is_some() => m.origin().unwrap().0,
            _ => ctx.row,
        } as f64 + 1.0),
        Func::Column => n(match a.first() {
            Some(Value::M(m)) if m.origin().is_some() => m.origin().unwrap().1,
            _ => ctx.col,
        } as f64 + 1.0),
        Func::Rows => n(matrix(a.first()).rows() as f64),
        Func::Columns => n(matrix(a.first()).cols() as f64),
        // --- arrays: these return more than one value, which the engine lays out from the formula's cell
        Func::Arrayformula => match a.first() {
            Some(Value::M(m)) => Ok(Value::M(Matrix::of(m.to_array(eng)))),
            Some(v) => Ok(v.clone()),
            None => Err(E::Value),
        },
        Func::Sequence => {
            let rows = num(a, 0, ctx)?.trunc();
            let cols = num_or(a, 1, 1.0, ctx)?.trunc();
            let start = num_or(a, 2, 1.0, ctx)?;
            let step = num_or(a, 3, 1.0, ctx)?;
            if rows < 1.0 || cols < 1.0 || rows * cols > MAX_SPILL as f64 {
                return Err(E::Num);
            }
            let (rows, cols) = (rows as usize, cols as usize);
            let mut out = Vec::with_capacity(rows);
            for r in 0..rows {
                let mut line = Vec::with_capacity(cols);
                for c in 0..cols {
                    line.push(Scalar::Num(clean(start + (r * cols + c) as f64 * step)?));
                }
                out.push(line);
            }
            Ok(Value::M(Matrix::of(out)))
        }
        Func::Transpose => {
            let m = matrix(a.first());
            let data = m.to_array(eng);
            let out = (0..m.cols()).map(|c| data.iter().map(|row| row.get(c).cloned().unwrap_or(Scalar::Empty)).collect()).collect();
            Ok(Value::M(Matrix::of(out)))
        }
        Func::Filter => {
            let m = matrix(a.first());
            let include = matrix(a.get(1));
            let keep = |v: Scalar| -> R<bool> {
                match v {
                    Scalar::Err(e) => Err(e),
                    Scalar::Empty => Ok(false),
                    Scalar::Str(_) => Err(E::Value),
                    Scalar::Bool(x) => Ok(x),
                    Scalar::Num(x) => Ok(x != 0.0),
                }
            };
            let data = m.to_array(eng);
            let mut out: Vec<Vec<Scalar>> = Vec::new();
            // The include vector says which rows to keep, or (when it lies along the top) which columns.
            if include.cols() == 1 && include.rows() == m.rows() {
                for (r, row) in data.into_iter().enumerate() {
                    if keep(include.get(eng, r, 0))? {
                        out.push(row);
                    }
                }
            } else if include.rows() == 1 && include.cols() == m.cols() {
                let mut cols = Vec::new();
                for c in 0..m.cols() {
                    if keep(include.get(eng, 0, c))? {
                        cols.push(c);
                    }
                }
                if !cols.is_empty() {
                    out = data.iter().map(|row| cols.iter().map(|&c| row.get(c).cloned().unwrap_or(Scalar::Empty)).collect()).collect();
                }
            } else {
                return Err(E::Value);
            }
            if out.is_empty() {
                return match a.get(2) {
                    Some(v) => Ok(v.clone()),
                    None => Err(E::NA),
                };
            }
            Ok(Value::M(Matrix::of(out)))
        }
        Func::Sort => {
            let m = matrix(a.first());
            let data = m.to_array(eng);
            let col = num_or(a, 1, 1.0, ctx)?.trunc();
            if col < 1.0 || col > m.cols() as f64 {
                return Err(E::Value);
            }
            let col = col as usize - 1;
            // 1 or TRUE sorts ascending; -1, 0 or FALSE descending.
            let ascending = num_or(a, 2, 1.0, ctx)? > 0.0;
            let rank = |v: &Scalar| match v {
                Scalar::Num(_) => 0,
                Scalar::Str(_) => 1,
                Scalar::Bool(_) => 2,
                _ => 3,
            };
            let empty = Scalar::Empty;
            let mut order: Vec<usize> = (0..data.len()).collect();
            order.sort_by(|&x, &y| {
                use std::cmp::Ordering::{Greater, Less};
                let p = data[x].get(col).unwrap_or(&empty);
                let q = data[y].get(col).unwrap_or(&empty);
                // Blanks go last whichever way the rest is sorted.
                if p.is_empty() || q.is_empty() {
                    return if p.is_empty() && q.is_empty() {
                        x.cmp(&y)
                    } else if p.is_empty() {
                        Greater
                    } else {
                        Less
                    };
                }
                let rp = rank(p);
                let mut d = (rp - rank(q)) as f64;
                if d == 0.0 && rp != 3 {
                    d = compare(p, q).unwrap_or(0.0);
                }
                let d = if ascending { d } else { -d };
                if d < 0.0 {
                    Less
                } else if d > 0.0 {
                    Greater
                } else {
                    x.cmp(&y)
                }
            });
            Ok(Value::M(Matrix::of(order.into_iter().map(|i| data[i].clone()).collect())))
        }
        Func::Unique => {
            let mut seen = std::collections::HashSet::new();
            let mut out = Vec::new();
            for row in matrix(a.first()).to_array(eng) {
                let mut k = String::new();
                for v in &row {
                    unique_key(v, &mut k);
                    k.push('\u{1}');
                }
                if seen.insert(k) {
                    out.push(row);
                }
            }
            Ok(Value::M(Matrix::of(out)))
        }
        Func::Countunique => {
            let mut seen = std::collections::HashSet::new();
            for v in a {
                each_scalar(v, ctx, &mut |x, _| {
                    match x {
                        Scalar::Err(e) => return Err(*e),
                        Scalar::Empty => {}
                        _ => {
                            let mut k = String::new();
                            unique_key(x, &mut k);
                            seen.insert(k);
                        }
                    }
                    Ok(())
                })?;
            }
            n(seen.len() as f64)
        }
        Func::Index => {
            let m = matrix(a.first());
            let mut r = num_or(a, 1, 0.0, ctx)?;
            let mut c = num_or(a, 2, 0.0, ctx)?;
            // A single row or column may be indexed with one number.
            if a.len() < 3 && m.rows() == 1 {
                c = r;
                r = 1.0;
            }
            if r == 0.0 && m.rows() == 1 {
                r = 1.0;
            }
            if c == 0.0 && m.cols() == 1 {
                c = 1.0;
            }
            if r < 0.0 || c < 0.0 || r > m.rows() as f64 || c > m.cols() as f64 {
                return Err(E::Ref);
            }
            if r == 0.0 {
                return Ok(Value::M(Matrix::of((0..m.rows()).map(|i| vec![get_f(&m, ctx, i as f64, c - 1.0)]).collect())));
            }
            if c == 0.0 {
                let row = if r.fract() == 0.0 { (0..m.cols()).map(|j| m.get(eng, r as usize - 1, j)).collect() } else { Vec::new() };
                return Ok(Value::M(Matrix::of(vec![row])));
            }
            s(get_f(&m, ctx, r - 1.0, c - 1.0))
        }
        Func::Match => {
            let keys = vector(&matrix(a.get(1)), ctx);
            match lookup_index(&arg_scalar(a, 0, ctx), &keys, num_or(a, 2, 1.0, ctx)?)? {
                Some(i) => n(i as f64 + 1.0),
                None => Err(E::NA),
            }
        }
        Func::Vlookup | Func::Hlookup => {
            let vertical = f == Func::Vlookup;
            let m = matrix(a.get(1));
            let index = num(a, 2, ctx)?;
            let approx = boolean(a, 3, true, ctx)?;
            if index < 1.0 || index > if vertical { m.cols() } else { m.rows() } as f64 {
                return Err(E::Ref);
            }
            let keys: Vec<Scalar> = (0..if vertical { m.rows() } else { m.cols() }).map(|i| if vertical { m.get(eng, i, 0) } else { m.get(eng, 0, i) }).collect();
            let i = lookup_index(&arg_scalar(a, 0, ctx), &keys, if approx { 1.0 } else { 0.0 })?.ok_or(E::NA)? as f64;
            s(if vertical { get_f(&m, ctx, i, index - 1.0) } else { get_f(&m, ctx, index - 1.0, i) })
        }
        Func::Xlookup => {
            let keys = vector(&matrix(a.get(1)), ctx);
            let results = matrix(a.get(2));
            let mode = num_or(a, 4, 0.0, ctx)?;
            let needle = arg_scalar(a, 0, ctx);
            // match_mode: 0 exact, -1 exact or next smaller, 1 exact or next larger.
            let mut found = lookup_index(&needle, &keys, 0.0)?;
            if found.is_none() && (mode == -1.0 || mode == 1.0) {
                let mut best: Option<&Scalar> = None;
                for (idx, k) in keys.iter().enumerate() {
                    if k.is_empty() || k.is_err() || k.kind() != needle.kind() {
                        continue;
                    }
                    let d = compare(k, &needle)?;
                    let side = if mode == -1.0 { d < 0.0 } else { d > 0.0 };
                    let closer = match best {
                        None => true,
                        Some(bst) => {
                            let e = compare(k, bst)?;
                            if mode == -1.0 {
                                e > 0.0
                            } else {
                                e < 0.0
                            }
                        }
                    };
                    if side && closer {
                        best = Some(k);
                        found = Some(idx);
                    }
                }
            }
            match found {
                None => match a.get(3) {
                    None | Some(Value::S(Scalar::Empty)) => Err(E::NA),
                    Some(v) => Ok(v.clone()),
                },
                Some(i) => s(if results.cols() == 1 || results.rows() > 1 { results.get(eng, i, 0) } else { results.get(eng, 0, i) }),
            }
        }

        // --- date & time
        Func::Now => n(local_ms_to_serial(local_now_ms(), d1904)),
        Func::Today => n(local_ms_to_serial(local_now_ms(), d1904).floor()),
        Func::Date => {
            let mut y = num(a, 0, ctx)?.trunc();
            if y < 1900.0 {
                y += 1900.0;
            }
            n(parts_to_serial(y, num(a, 1, ctx)?.trunc(), num(a, 2, ctx)?.trunc(), 0.0, 0.0, 0.0, d1904))
        }
        Func::Time => n(((num(a, 0, ctx)? * 3600.0 + num(a, 1, ctx)? * 60.0 + num(a, 2, ctx)?) / 86400.0) % 1.0),
        Func::Year | Func::Month | Func::Day | Func::Hour | Func::Minute | Func::Second => {
            let p = serial_to_parts(date_serial(a, 0, ctx)?, d1904);
            n(match f {
                Func::Year => p.year,
                Func::Month => p.month,
                Func::Day => p.day,
                Func::Hour => p.hour,
                Func::Minute => p.minute,
                _ => p.second,
            })
        }
        Func::Weekday => {
            let wd = serial_to_parts(date_serial(a, 0, ctx)?, d1904).weekday;
            let kind = num_or(a, 1, 1.0, ctx)?;
            n(if kind == 2.0 { (wd + 6.0) % 7.0 + 1.0 } else if kind == 3.0 { (wd + 6.0) % 7.0 } else { wd + 1.0 })
        }
        Func::Days => n(num(a, 0, ctx)?.floor() - num(a, 1, ctx)?.floor()),
        Func::Edate | Func::Eomonth => {
            let end = f == Func::Eomonth;
            let p = serial_to_parts(date_serial(a, 0, ctx)?, d1904);
            let months = num(a, 1, ctx)?.trunc();
            if !(p.year.is_finite() && months.abs() < 1e7) {
                return n(f64::NAN);
            }
            let m0 = p.month as i64 - 1 + months as i64;
            let (ty, tm) = (p.year as i64 + m0.div_euclid(12), m0.rem_euclid(12) + 1);
            let last = days_in_month(ty, tm) as f64;
            n(parts_to_serial(ty as f64, tm as f64, if end { last } else { p.day.min(last) }, 0.0, 0.0, 0.0, d1904))
        }
        Func::Datedif => {
            let start = date_serial(a, 0, ctx)?.floor();
            let end = date_serial(a, 1, ctx)?.floor();
            if start > end {
                return Err(E::Num);
            }
            let p = serial_to_parts(start, d1904);
            let q = serial_to_parts(end, d1904);
            let months = (q.year - p.year) * 12.0 + (q.month - p.month) - if q.day < p.day { 1.0 } else { 0.0 };
            match text(a, 2, ctx)?.to_uppercase().as_str() {
                "D" => n(end - start),
                "M" => n(months),
                "Y" => n((months / 12.0).floor()),
                "YM" => n(months % 12.0),
                _ => Err(E::Num),
            }
        }

        // --- information
        Func::Isblank => b(arg_scalar(a, 0, ctx).is_empty()),
        Func::Isnumber => b(arg_scalar(a, 0, ctx).kind() == 0),
        Func::Istext => b(arg_scalar(a, 0, ctx).kind() == 1),
        Func::Isnontext => b(arg_scalar(a, 0, ctx).kind() != 1),
        Func::Islogical => b(arg_scalar(a, 0, ctx).kind() == 2),
        // --- trigonometry
        Func::Sin => n(clean(num(a, 0, ctx)?.sin())?),
        Func::Cos => n(clean(num(a, 0, ctx)?.cos())?),
        Func::Tan => n(clean(num(a, 0, ctx)?.tan())?),
        Func::Atan => n(clean(num(a, 0, ctx)?.atan())?),
        Func::Sinh => n(clean(num(a, 0, ctx)?.sinh())?),
        Func::Cosh => n(clean(num(a, 0, ctx)?.cosh())?),
        Func::Tanh => n(clean(num(a, 0, ctx)?.tanh())?),
        Func::Radians => n(clean(num(a, 0, ctx)? * std::f64::consts::PI / 180.0)?),
        Func::Degrees => n(clean(num(a, 0, ctx)? * 180.0 / std::f64::consts::PI)?),
        Func::Asin | Func::Acos => {
            let x = num(a, 0, ctx)?;
            if !(-1.0..=1.0).contains(&x) {
                return Err(E::Num);
            }
            n(clean(if f == Func::Asin { x.asin() } else { x.acos() })?)
        }
        // Excel's argument order: the x coordinate first.
        Func::Atan2 => {
            let x = num(a, 0, ctx)?;
            let y = num(a, 1, ctx)?;
            if x == 0.0 && y == 0.0 {
                return Err(E::Div0);
            }
            n(clean(y.atan2(x))?)
        }

        // --- more arithmetic
        Func::Quotient => {
            let d = num(a, 1, ctx)?;
            if d == 0.0 {
                return Err(E::Div0);
            }
            n((num(a, 0, ctx)? / d).trunc())
        }
        Func::Gcd | Func::Lcm => {
            let mut xs = numbers(a, ctx)?;
            for x in xs.iter_mut() {
                if *x < 0.0 || *x > 9007199254740992.0 {
                    return Err(E::Num);
                }
                *x = x.trunc();
            }
            if f == Func::Gcd {
                n(xs.iter().fold(0.0, |g, &x| gcd2(g, x)))
            } else {
                n(clean(xs.iter().fold(1.0, |l, &x| if l == 0.0 || x == 0.0 { 0.0 } else { l / gcd2(l, x) * x }))?)
            }
        }
        Func::Fact => {
            let k = num(a, 0, ctx)?.trunc();
            if !(0.0..=170.0).contains(&k) {
                return Err(E::Num);
            }
            let mut out = 1.0;
            let mut i = 2.0;
            while i <= k {
                out *= i;
                i += 1.0;
            }
            n(out)
        }
        Func::Combin => {
            let total = num(a, 0, ctx)?.trunc();
            let mut k = num(a, 1, ctx)?.trunc();
            if total < 0.0 || k < 0.0 || k > total {
                return Err(E::Num);
            }
            if total - k < k {
                k = total - k;
            }
            if k > 1_000_000.0 {
                return Err(E::Num);
            }
            let mut c = 1.0;
            let mut i = 1.0;
            while i <= k {
                c = c * (total - k + i) / i;
                i += 1.0;
            }
            n(clean(js_round(c))?)
        }
        Func::Mround => {
            let x = num(a, 0, ctx)?;
            let m = num(a, 1, ctx)?;
            if m == 0.0 {
                return n(0.0);
            }
            if x != 0.0 && (x < 0.0) != (m < 0.0) {
                return Err(E::Num);
            }
            n(clean(js_round(x / m) * m)?)
        }
        Func::Even => {
            let x = num(a, 0, ctx)?;
            let r = (x.abs() / 2.0).ceil() * 2.0;
            n(if x < 0.0 { -r } else { r })
        }
        Func::Odd => {
            let x = num(a, 0, ctx)?;
            let mut r = x.abs().ceil();
            if r % 2.0 == 0.0 {
                r += 1.0;
            }
            n(if x < 0.0 { -r } else { r })
        }
        Func::Sumsq => {
            let xs: Vec<f64> = numbers(a, ctx)?.iter().map(|x| x * x).collect();
            n(sum(&xs)?)
        }
        Func::Iseven => b(num(a, 0, ctx)?.trunc() % 2.0 == 0.0),
        Func::Isodd => b((num(a, 0, ctx)?.trunc() % 2.0).abs() == 1.0),

        // --- more statistics
        Func::Mode | Func::ModeSngl => {
            let xs = numbers(a, ctx)?;
            let mut count: std::collections::HashMap<u64, u32> = std::collections::HashMap::new();
            let mut most = 1;
            for x in &xs {
                let c = count.entry((x + 0.0).to_bits()).or_insert(0);
                *c += 1;
                most = most.max(*c);
            }
            if most < 2 {
                return Err(E::NA);
            }
            // The first value, in the order given, among those that occur most often.
            n(*xs.iter().find(|x| count[&(*x + 0.0).to_bits()] == most).unwrap())
        }
        Func::Rank | Func::RankEq => {
            let x = num(a, 0, ctx)?;
            let xs = numbers(&a[1..2], ctx)?;
            let ascending = num_or(a, 2, 0.0, ctx)? != 0.0;
            if !xs.contains(&x) {
                return Err(E::NA);
            }
            n(xs.iter().filter(|&&v| if ascending { v < x } else { v > x }).count() as f64 + 1.0)
        }
        Func::Percentile | Func::PercentileInc => n(percentile(numbers(&a[..1], ctx)?, num(a, 1, ctx)?)?),
        Func::Quartile | Func::QuartileInc => {
            let q = num(a, 1, ctx)?.trunc();
            if !(0.0..=4.0).contains(&q) {
                return Err(E::Num);
            }
            n(percentile(numbers(&a[..1], ctx)?, q / 4.0)?)
        }
        Func::Avedev => {
            let xs = numbers(a, ctx)?;
            if xs.is_empty() {
                return Err(E::Num);
            }
            let mean = sum(&xs)? / xs.len() as f64;
            let dev: Vec<f64> = xs.iter().map(|x| (x - mean).abs()).collect();
            n(clean(sum(&dev)? / xs.len() as f64)?)
        }
        Func::Geomean => {
            let xs = numbers(a, ctx)?;
            if xs.is_empty() || xs.iter().any(|&x| x <= 0.0) {
                return Err(E::Num);
            }
            let logs: Vec<f64> = xs.iter().map(|x| x.ln()).collect();
            n(clean((sum(&logs)? / xs.len() as f64).exp())?)
        }

        // --- more text
        Func::Char => {
            let k = num(a, 0, ctx)?.trunc();
            if !(1.0..=255.0).contains(&k) {
                return Err(E::Value);
            }
            t(char::from_u32(k as u32).map(String::from).unwrap_or_default())
        }
        Func::Code => match text(a, 0, ctx)?.encode_utf16().next() {
            Some(unit) => n(unit as f64),
            None => Err(E::Value),
        },
        Func::Unichar => {
            let k = num(a, 0, ctx)?.trunc();
            if !(1.0..=1_114_111.0).contains(&k) {
                return Err(E::Value);
            }
            match char::from_u32(k as u32) {
                Some(ch) => t(String::from(ch)),
                None => Err(E::Value), // a surrogate is not a character
            }
        }
        Func::Unicode => match text(a, 0, ctx)?.chars().next() {
            Some(ch) => n(ch as u32 as f64),
            None => Err(E::Value),
        },
        Func::Clean => t(text(a, 0, ctx)?.chars().filter(|ch| (*ch as u32) >= 32).collect::<String>()),
        Func::Join => {
            let sep = text(a, 0, ctx)?;
            let mut parts: Vec<Rc<str>> = Vec::new();
            for v in &a[1..] {
                match v {
                    Value::M(m) => {
                        for row in m.to_array(eng) {
                            for x in row {
                                parts.push(to_text(&x)?);
                            }
                        }
                    }
                    Value::S(x) => parts.push(to_text(x)?),
                }
            }
            let all: Vec<&str> = parts.iter().map(|p| &**p).collect();
            t(all.join(&sep))
        }
        Func::Split => {
            let src = text(a, 0, ctx)?;
            let delimiter = text(a, 1, ctx)?;
            if delimiter.is_empty() {
                return Err(E::Value);
            }
            let mut parts: Vec<String> = if boolean(a, 2, true, ctx)? {
                // Every character of the delimiter separates on its own.
                let mut out = vec![String::new()];
                for ch in src.chars() {
                    if delimiter.contains(ch) {
                        out.push(String::new());
                    } else {
                        out.last_mut().unwrap().push(ch);
                    }
                }
                out
            } else {
                src.split(&*delimiter).map(String::from).collect()
            };
            if boolean(a, 3, true, ctx)? {
                parts.retain(|p| !p.is_empty());
            }
            if parts.is_empty() {
                return Err(E::Value);
            }
            let row = parts.into_iter().map(|p| parse_number(&p).map_or_else(|| Scalar::str(&p), Scalar::Num)).collect();
            Ok(Value::M(Matrix::of(vec![row])))
        }

        // --- more dates
        Func::Weeknum => {
            let day = date_serial(a, 0, ctx)?.floor();
            let kind = num_or(a, 1, 1.0, ctx)?;
            if kind != 1.0 && kind != 2.0 {
                return Err(E::Num);
            }
            let jan1 = jan1_of(day, d1904);
            let wd = serial_to_parts(jan1, d1904).weekday;
            n(((day - jan1 + if kind == 2.0 { (wd + 6.0) % 7.0 } else { wd }) / 7.0).floor() + 1.0)
        }
        Func::Isoweeknum => {
            let day = date_serial(a, 0, ctx)?.floor();
            // The ISO week of a date is the week of its Thursday.
            let thursday = day - ((serial_to_parts(day, d1904).weekday + 6.0) % 7.0) + 3.0;
            if thursday < 0.0 {
                return Err(E::Num);
            }
            n(((thursday - jan1_of(thursday, d1904)) / 7.0).floor() + 1.0)
        }
        Func::Networkdays => {
            let start = date_serial(a, 0, ctx)?.floor();
            let end = date_serial(a, 1, ctx)?.floor();
            let off = days_off(a, 2, ctx)?;
            let mut count = 0.0;
            let mut d = start.min(end);
            while d <= start.max(end) {
                if is_workday(d, &off, d1904) {
                    count += 1.0;
                }
                d += 1.0;
            }
            n(if start <= end { count } else { -count })
        }
        Func::Workday => {
            let mut day = date_serial(a, 0, ctx)?.floor();
            let mut left = num(a, 1, ctx)?.trunc();
            let off = days_off(a, 2, ctx)?;
            if left.abs() > 1_000_000.0 {
                return Err(E::Num);
            }
            let step = if left < 0.0 { -1.0 } else { 1.0 };
            while left != 0.0 {
                day += step;
                if !(0.0..=2_958_465.0).contains(&day) {
                    return Err(E::Num);
                }
                if is_workday(day, &off, d1904) {
                    left -= step;
                }
            }
            n(day)
        }

        // --- loans and investments
        Func::Pmt => {
            let rate = num(a, 0, ctx)?;
            let nper = num(a, 1, ctx)?;
            let pv = num(a, 2, ctx)?;
            let fv = num_or(a, 3, 0.0, ctx)?;
            let due = if num_or(a, 4, 0.0, ctx)? != 0.0 { 1.0 } else { 0.0 };
            if nper == 0.0 {
                return Err(E::Num);
            }
            if rate == 0.0 {
                return n(clean(-(pv + fv) / nper)?);
            }
            let g = js_pow(1.0 + rate, nper);
            n(clean((-rate * (pv * g + fv)) / ((g - 1.0) * (1.0 + rate * due)))?)
        }
        Func::Fv => {
            let rate = num(a, 0, ctx)?;
            let nper = num(a, 1, ctx)?;
            let pmt = num(a, 2, ctx)?;
            let pv = num_or(a, 3, 0.0, ctx)?;
            let due = if num_or(a, 4, 0.0, ctx)? != 0.0 { 1.0 } else { 0.0 };
            if rate == 0.0 {
                return n(clean(-(pv + pmt * nper))?);
            }
            let g = js_pow(1.0 + rate, nper);
            n(clean(-(pv * g + (pmt * (1.0 + rate * due) * (g - 1.0)) / rate))?)
        }
        Func::Pv => {
            let rate = num(a, 0, ctx)?;
            let nper = num(a, 1, ctx)?;
            let pmt = num(a, 2, ctx)?;
            let fv = num_or(a, 3, 0.0, ctx)?;
            let due = if num_or(a, 4, 0.0, ctx)? != 0.0 { 1.0 } else { 0.0 };
            if rate == 0.0 {
                return n(clean(-(fv + pmt * nper))?);
            }
            let g = js_pow(1.0 + rate, nper);
            n(clean(-(fv + (pmt * (1.0 + rate * due) * (g - 1.0)) / rate) / g)?)
        }
        Func::Npv => {
            let rate = num(a, 0, ctx)?;
            if rate == -1.0 {
                return Err(E::Div0);
            }
            let mut total = 0.0;
            for (i, v) in numbers(&a[1..], ctx)?.iter().enumerate() {
                total += v / js_pow(1.0 + rate, i as f64 + 1.0);
            }
            n(clean(total)?)
        }
        // An aggregate that leaves out rows a filter hides and, with codes 101 to 111, rows hidden by hand.
        Func::Subtotal => {
            let mut code = num(a, 0, ctx)?.trunc();
            let skip_by_hand = code > 100.0;
            if skip_by_hand {
                code -= 100.0;
            }
            if !(1.0..=11.0).contains(&code) {
                return Err(E::Value);
            }
            let code = code as u32;
            let counting = code == 2 || code == 3;
            let mut xs: Vec<f64> = Vec::new();
            let mut filled = 0.0;
            for v in &a[1..] {
                let m = match v {
                    Value::S(Scalar::Empty) => continue,
                    Value::S(x) => {
                        filled += 1.0;
                        xs.push(to_number(x)?);
                        continue;
                    }
                    Value::M(m) => m,
                };
                for r in 0..m.rows() {
                    let state = match m {
                        Matrix::Range { sheet, r1, .. } => eng.sheet(*sheet).row_state(r1 + r as u32),
                        Matrix::Arr(_) => 0,
                    };
                    if state & 2 != 0 || (skip_by_hand && state & 1 != 0) {
                        continue;
                    }
                    for c in 0..m.cols() {
                        match m.get(eng, r, c) {
                            Scalar::Empty => {}
                            Scalar::Err(e) => {
                                filled += 1.0;
                                if !counting {
                                    return Err(e);
                                }
                            }
                            Scalar::Num(x) => {
                                filled += 1.0;
                                xs.push(x);
                            }
                            _ => filled += 1.0,
                        }
                    }
                }
            }
            match code {
                1 => {
                    if xs.is_empty() {
                        return Err(E::Div0);
                    }
                    n(clean(sum(&xs)? / xs.len() as f64)?)
                }
                2 => n(xs.len() as f64),
                3 => n(filled),
                4 => n(xs.iter().copied().reduce(|m, x| if x > m { x } else { m }).unwrap_or(0.0)),
                5 => n(xs.iter().copied().reduce(|m, x| if x < m { x } else { m }).unwrap_or(0.0)),
                6 => n(clean(xs.iter().product())?),
                7 => n(variance(&xs, true)?.sqrt()),
                8 => n(variance(&xs, false)?.sqrt()),
                9 => n(sum(&xs)?),
                10 => n(variance(&xs, true)?),
                _ => n(variance(&xs, false)?),
            }
        }
        Func::Na => s(Scalar::Err(E::NA)),
        Func::If | Func::Ifs | Func::Iferror | Func::Ifna | Func::Switch | Func::Choose | Func::Iserror | Func::Iserr | Func::Isna => Err(E::Error),
    }
}

fn gcd2(mut x: f64, mut y: f64) -> f64 {
    while y != 0.0 {
        let r = x % y;
        x = y;
        y = r;
    }
    x
}

/// Linear interpolation between the two values either side of the k-th fraction of the sorted list.
fn percentile(mut xs: Vec<f64>, k: f64) -> R<f64> {
    if xs.is_empty() || !(0.0..=1.0).contains(&k) {
        return Err(E::Num);
    }
    xs.sort_by(|p, q| p.partial_cmp(q).unwrap_or(std::cmp::Ordering::Equal));
    let pos = k * (xs.len() - 1) as f64;
    let lo = pos.floor() as usize;
    let hi = (lo + 1).min(xs.len() - 1);
    clean(xs[lo] + (pos - lo as f64) * (xs[hi] - xs[lo]))
}

fn jan1_of(day: f64, d1904: bool) -> f64 {
    parts_to_serial(serial_to_parts(day, d1904).year, 1.0, 1.0, 0.0, 0.0, 0.0, d1904)
}

/// The days named in an optional holidays argument.
fn days_off(a: &[Value], i: usize, ctx: &Ctx) -> R<std::collections::HashSet<u64>> {
    let mut out = std::collections::HashSet::new();
    match a.get(i) {
        None | Some(Value::S(Scalar::Empty)) => {}
        Some(_) => {
            for x in numbers(&a[i..i + 1], ctx)? {
                out.insert(x.floor().to_bits());
            }
        }
    }
    Ok(out)
}

fn is_workday(day: f64, off: &std::collections::HashSet<u64>, d1904: bool) -> bool {
    let wd = serial_to_parts(day, d1904).weekday;
    wd != 0.0 && wd != 6.0 && !off.contains(&day.to_bits())
}

fn date_serial(a: &[Value], i: usize, ctx: &Ctx) -> R<f64> {
    let v = num(a, i, ctx)?;
    // Serial 2958465 is 31 Dec 9999, the last date Excel represents.
    if v < 0.0 || v >= 2_958_466.0 {
        return Err(E::Num);
    }
    Ok(v)
}
