//! Excel number-format codes; a port of `packages/core/src/numfmt.ts` (used by TEXT).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use crate::dates::serial_to_parts;
use crate::value::*;

const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const COLORS: [&str; 8] = ["black", "blue", "cyan", "green", "magenta", "red", "white", "yellow"];

enum Part {
    Lit(String),
    Num,
    Text,
    Date(String),
}

#[derive(PartialEq)]
enum Kind {
    Number,
    Date,
    Text,
    General,
}

struct Section {
    parts: Vec<Part>,
    kind: Kind,
    int_zeros: usize,
    dec_zeros: usize,
    dec_digits: usize,
    grouping: bool,
    scale: i32,
    percent: i32,
    exp_digits: usize,
    exp_plus: bool,
    hour12: bool,
}

fn find(code: &[char], c: char, from: usize) -> usize {
    (from..code.len()).find(|&i| code[i] == c).unwrap_or(code.len())
}

fn split_sections(code: &[char]) -> Vec<Vec<char>> {
    let mut out = Vec::new();
    let mut cur = Vec::new();
    let mut i = 0;
    while i < code.len() {
        let ch = code[i];
        if ch == '"' {
            let end = find(code, '"', i + 1);
            cur.extend_from_slice(&code[i..(end + 1).min(code.len())]);
            i = end;
        } else if ch == '\\' {
            cur.push(ch);
            if let Some(&nx) = code.get(i + 1) {
                cur.push(nx);
            }
            i += 1;
        } else if ch == '[' {
            let end = find(code, ']', i);
            cur.extend_from_slice(&code[i..(end + 1).min(code.len())]);
            i = end;
        } else if ch == ';' {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    out.push(cur);
    out
}

fn lit(parts: &mut Vec<Part>, text: &str) {
    if let Some(Part::Lit(s)) = parts.last_mut() {
        s.push_str(text);
    } else {
        parts.push(Part::Lit(text.to_string()));
    }
}

fn compile_section(code: &[char]) -> Section {
    let mut s = Section {
        parts: Vec::new(),
        kind: Kind::General,
        int_zeros: 0,
        dec_zeros: 0,
        dec_digits: 0,
        grouping: false,
        scale: 0,
        percent: 0,
        exp_digits: 0,
        exp_plus: false,
        hour12: false,
    };
    let lower: Vec<char> = code.iter().map(|c| c.to_ascii_lowercase()).collect();
    let lower_text: String = lower.iter().collect();
    if js_trim(&lower_text) == "general" || code.is_empty() {
        return s;
    }
    let (mut saw_num, mut after_dot, mut num_placed, mut fraction) = (false, false, false, false);
    let starts = |i: usize, text: &str| text.chars().enumerate().all(|(k, c)| lower.get(i + k) == Some(&c));
    let mut i = 0;
    while i < code.len() {
        let ch = code[i];
        let lc = lower[i];
        let next = code.get(i + 1).copied();
        if ch == '"' {
            let end = find(code, '"', i + 1);
            lit(&mut s.parts, &code[i + 1..end].iter().collect::<String>());
            i = end;
        } else if ch == '\\' {
            i += 1;
            if let Some(c) = code.get(i) {
                lit(&mut s.parts, &c.to_string());
            }
        } else if ch == '_' {
            lit(&mut s.parts, " ");
            i += 1;
        } else if ch == '*' {
            i += 1; // repeat-fill character: no fixed width to fill, so drop it
        } else if ch == '[' {
            let end = find(code, ']', i);
            let inner: String = code[i + 1..end].iter().collect();
            let il = inner.to_lowercase();
            if matches!(il.as_str(), "h" | "hh" | "m" | "mm" | "s" | "ss") {
                s.parts.push(Part::Date(format!("[{}]", &il[..1])));
            } else if COLORS.contains(&il.as_str()) {
                // colour: parsed, not rendered as text
            } else if let Some(rest) = inner.strip_prefix('$') {
                // [$€-407]: currency symbol then locale id
                let sym = rest.split('-').next().unwrap_or("");
                if !sym.is_empty() {
                    lit(&mut s.parts, sym);
                }
            }
            i = end;
        } else if ch == '0' || ch == '#' || ch == '?' {
            if !num_placed {
                s.parts.push(Part::Num);
                num_placed = true;
            }
            saw_num = true;
            if after_dot {
                s.dec_digits += 1;
                if ch != '#' {
                    s.dec_zeros = s.dec_digits;
                }
            } else if ch != '#' {
                s.int_zeros += 1;
            }
        } else if ch == '.' && !s.parts.iter().any(|p| matches!(p, Part::Date(_))) {
            if !num_placed {
                s.parts.push(Part::Num);
                num_placed = true;
            }
            saw_num = true;
            after_dot = true;
        } else if ch == ',' && saw_num {
            // Between digits it groups thousands; trailing, it scales by 1000.
            let mut j = i + 1;
            while code.get(j) == Some(&',') {
                j += 1;
            }
            if matches!(code.get(j), Some('0') | Some('#') | Some('?')) {
                s.grouping = true;
            } else {
                s.scale += 1;
            }
        } else if ch == '%' {
            s.percent += 1;
            lit(&mut s.parts, "%");
        } else if lc == 'e' && (next == Some('+') || next == Some('-')) && saw_num {
            s.exp_plus = next == Some('+');
            let mut j = i + 2;
            while matches!(code.get(j), Some('0') | Some('#') | Some('?')) {
                j += 1;
            }
            s.exp_digits = (j - (i + 2)).max(1);
            i = j - 1;
        } else if ch == '@' {
            s.parts.push(Part::Text);
        } else if "ymdhs".contains(lc) {
            let mut j = i;
            while lower.get(j) == Some(&lc) {
                j += 1;
            }
            s.parts.push(Part::Date(std::iter::repeat(lc).take(j - i).collect()));
            i = j - 1;
        } else if starts(i, "am/pm") {
            s.parts.push(Part::Date("ampm".into()));
            s.hour12 = true;
            i += 4;
        } else if starts(i, "a/p") {
            s.parts.push(Part::Date("a/p".into()));
            s.hour12 = true;
            i += 2;
        } else if ch == '/' && saw_num {
            fraction = true;
        } else {
            lit(&mut s.parts, &ch.to_string());
        }
        i += 1;
    }

    let has_date = s.parts.iter().any(|p| matches!(p, Part::Date(_)));
    if has_date {
        s.kind = Kind::Date;
        // "m" means minutes when it follows hours or precedes seconds.
        let idxs: Vec<usize> = (0..s.parts.len()).filter(|&k| matches!(s.parts[k], Part::Date(_))).collect();
        let token = |parts: &Vec<Part>, k: Option<&usize>| -> String {
            match k.map(|&k| &parts[k]) {
                Some(Part::Date(t)) => t.clone(),
                _ => String::new(),
            }
        };
        for (n, &k) in idxs.iter().enumerate() {
            let cur = token(&s.parts, Some(&k));
            if cur != "m" && cur != "mm" {
                continue;
            }
            let prev = if n > 0 { token(&s.parts, idxs.get(n - 1)) } else { String::new() };
            let next = token(&s.parts, idxs.get(n + 1));
            if prev.starts_with('h') || prev == "[h]" || next.starts_with('s') {
                s.parts[k] = Part::Date(if cur == "m" { "M".into() } else { "MM".into() });
            }
        }
    } else if saw_num && !fraction {
        s.kind = Kind::Number;
    } else if s.parts.iter().any(|p| matches!(p, Part::Text)) {
        s.kind = Kind::Text;
    } else if !s.parts.is_empty() && !fraction {
        s.kind = Kind::Text; // pure literal section
    }
    s
}

thread_local! {
    static CACHE: RefCell<HashMap<String, Rc<Vec<Section>>>> = RefCell::new(HashMap::new());
}

fn compile(code: &str) -> Rc<Vec<Section>> {
    CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(hit) = cache.get(code) {
            return hit.clone();
        }
        let chars: Vec<char> = code.chars().collect();
        let sections = Rc::new(split_sections(&chars).iter().map(|sec| compile_section(sec)).collect::<Vec<_>>());
        if cache.len() > 2000 {
            cache.clear();
        }
        cache.insert(code.to_string(), sections.clone());
        sections
    })
}

/// toFixed that rounds the decimal the user sees (1.005 -> "1.01"), not its binary neighbour.
fn to_fixed_decimal(n: f64, digits: usize) -> String {
    if !n.is_finite() {
        return to_fixed(n, digits);
    }
    let digits = digits.min(100);
    // toPrecision(15) switches to exponent notation outside 1e-6..1e15, where the plain path applies.
    let p = format!("{:.14e}", n);
    let (mant, exp) = p.split_once('e').unwrap();
    let exp: i32 = exp.parse().unwrap_or(0);
    if n != 0.0 && !(-6..15).contains(&exp) {
        return to_fixed(n, digits);
    }
    let shifted: f64 = format!("{}e{}", mant, exp + digits as i32).parse().unwrap_or(f64::NAN);
    let r = js_round(shifted);
    if !r.is_finite() || r.abs() >= 1e21 {
        return to_fixed(n, digits);
    }
    let rounded: f64 = format!("{}e-{}", r, digits).parse().unwrap_or(f64::NAN);
    to_fixed(if rounded.is_finite() { rounded } else { n }, digits)
}

/// Drop optional (#) trailing decimals.
fn trim_decimals(fixed: String, s: &Section) -> String {
    if s.dec_digits == s.dec_zeros {
        return fixed;
    }
    let Some(dot) = fixed.find('.') else { return fixed };
    let b = fixed.as_bytes();
    let mut end = b.len();
    while end > dot + 1 + s.dec_zeros && b[end - 1] == b'0' {
        end -= 1;
    }
    if end == dot + 1 {
        end = dot;
    }
    fixed[..end].to_string()
}

/// A comma before each trailing group of three digits, exactly as the regex `\B(?=(\d{3})+(?!\d))` places them.
fn group(int_part: &str) -> String {
    let b = int_part.as_bytes();
    let mut out = String::with_capacity(b.len() + b.len() / 3);
    for i in 0..b.len() {
        if i > 0 && (b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_') {
            let digits = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
            if digits >= 3 && digits % 3 == 0 {
                out.push(',');
            }
        }
        out.push(b[i] as char);
    }
    out
}

fn pad_start(text: String, width: usize) -> String {
    if text.len() >= width {
        text
    } else {
        format!("{}{}", "0".repeat(width - text.len()), text)
    }
}

fn number_body(abs: f64, s: &Section) -> String {
    if s.exp_digits > 0 {
        if abs == 0.0 {
            return format!("{}E{}{}", to_fixed(0.0, s.dec_digits.min(100)), if s.exp_plus { "+" } else { "" }, "0".repeat(s.exp_digits));
        }
        let mut exp = abs.log10().floor();
        let mut mant = abs / js_pow(10.0, exp);
        if to_fixed(mant, s.dec_digits.min(100)).parse::<f64>().unwrap_or(0.0) >= 10.0 {
            mant /= 10.0;
            exp += 1.0;
        }
        let sign = if exp < 0.0 { "-" } else if s.exp_plus { "+" } else { "" };
        return format!("{}E{}{}", trim_decimals(to_fixed_decimal(mant, s.dec_digits), s), sign, pad_start(format!("{}", exp.abs()), s.exp_digits));
    }
    let fixed = trim_decimals(to_fixed_decimal(abs, s.dec_digits.min(20)), s);
    let (int_part, dec_part) = match fixed.split_once('.') {
        Some((i, d)) => (i.to_string(), Some(d.to_string())),
        None => (fixed.clone(), None),
    };
    let mut int_part = if int_part == "0" && s.int_zeros == 0 && dec_part.as_deref().map_or(false, |d| !d.is_empty()) { String::new() } else { int_part };
    int_part = pad_start(int_part, s.int_zeros);
    if s.grouping {
        int_part = group(&int_part);
    }
    match dec_part {
        Some(d) => format!("{}.{}", int_part, d),
        None => int_part,
    }
}

fn pad2(v: f64) -> String {
    if v < 10.0 {
        format!("0{}", js_number_string(v))
    } else {
        js_number_string(v)
    }
}

fn format_date(serial: f64, s: &Section, date1904: bool) -> String {
    // Outside 1900-01-00 .. 9999-12-31 there is no date to show; Excel fills the cell with #.
    if !(serial >= 0.0 && serial < 2_958_466.0) {
        return "########".into();
    }
    let p = serial_to_parts(serial, date1904);
    let h12 = if p.hour % 12.0 == 0.0 { 12.0 } else { p.hour % 12.0 };
    let hour = if s.hour12 { h12 } else { p.hour };
    let month = |m: f64| MONTHS.get((m - 1.0) as usize).copied().unwrap_or("");
    let day = |d: f64| DAYS.get(d as usize).copied().unwrap_or("");
    let mut out = String::new();
    for part in &s.parts {
        match part {
            Part::Lit(t) => out.push_str(t),
            Part::Date(t) => match t.as_str() {
                "y" | "yy" => out.push_str(&pad2(p.year % 100.0)),
                "m" => out.push_str(&js_number_string(p.month)),
                "mm" => out.push_str(&pad2(p.month)),
                "mmm" => out.push_str(&month(p.month).chars().take(3).collect::<String>()),
                "mmmm" => out.push_str(month(p.month)),
                "mmmmm" => out.push_str(&month(p.month).chars().take(1).collect::<String>()),
                "d" => out.push_str(&js_number_string(p.day)),
                "dd" => out.push_str(&pad2(p.day)),
                "ddd" => out.push_str(&day(p.weekday).chars().take(3).collect::<String>()),
                "h" => out.push_str(&js_number_string(hour)),
                "hh" => out.push_str(&pad2(hour)),
                "M" => out.push_str(&js_number_string(p.minute)),
                "MM" => out.push_str(&pad2(p.minute)),
                "s" => out.push_str(&js_number_string(p.second)),
                "ss" => out.push_str(&pad2(p.second)),
                "[h]" => out.push_str(&js_number_string((serial * 24.0 + 1e-9).floor())),
                "[m]" => out.push_str(&js_number_string((serial * 1440.0 + 1e-9).floor())),
                "[s]" => out.push_str(&js_number_string(js_round(serial * 86400.0))),
                "ampm" => out.push_str(if p.hour < 12.0 { "AM" } else { "PM" }),
                "a/p" => out.push_str(if p.hour < 12.0 { "A" } else { "P" }),
                other => {
                    if other.starts_with("yyy") {
                        out.push_str(&js_number_string(p.year));
                    } else if other.starts_with("dddd") {
                        out.push_str(day(p.weekday));
                    } else if other.starts_with("hh") {
                        out.push_str(&pad2(hour));
                    } else if other.starts_with("ss") {
                        out.push_str(&pad2(p.second));
                    }
                }
            },
            _ => {}
        }
    }
    out
}

fn join(s: &Section, text: &str) -> String {
    let mut out = String::new();
    for p in &s.parts {
        match p {
            Part::Lit(t) => out.push_str(t),
            Part::Text => out.push_str(text),
            _ => {}
        }
    }
    out
}

/// Render a value the way a cell with number format `code` displays it.
pub fn format_value(value: &Scalar, code: &str, date1904: bool) -> String {
    let value = match value {
        Scalar::Empty => return String::new(),
        Scalar::Err(e) => return e.text().to_string(),
        Scalar::Bool(v) => return if *v { "TRUE".into() } else { "FALSE".into() },
        Scalar::Str(text) => {
            if code.is_empty() {
                return text.to_string();
            }
            let sections = compile(code);
            let has_text = |s: &Section| s.parts.iter().any(|p| matches!(p, Part::Text));
            let section = if sections.len() >= 4 { sections.get(3) } else { sections.iter().find(|s| has_text(s)) };
            return match section {
                Some(s) if has_text(s) => join(s, text),
                _ => text.to_string(),
            };
        }
        Scalar::Num(v) => *v,
    };
    if code.is_empty() {
        return format_general(value);
    }
    let sections = compile(code);
    // Pick the section by sign. With one section, negatives keep their minus sign.
    let mut s = &sections[0];
    let mut abs = value;
    if sections.len() >= 2 && value < 0.0 {
        s = &sections[1];
        abs = -value;
    } else if sections.len() >= 3 && value == 0.0 {
        s = &sections[2];
    }
    match s.kind {
        Kind::General => return format_general(abs),
        Kind::Date => return format_date(value, s, date1904),
        // A text-only section applied to a number shows its literals.
        Kind::Text => return join(s, &format_general(value)),
        Kind::Number => {}
    }
    let negative = abs < 0.0;
    let mut v = abs.abs() * js_pow(100.0, s.percent as f64) / js_pow(1000.0, s.scale as f64);
    // Guard against binary noise such as 1.005 -> 1.00 before fixed rounding.
    v = round_sig(v, 15);
    let body = number_body(v, s);
    let mut out = String::new();
    for p in &s.parts {
        match p {
            Part::Lit(t) => out.push_str(t),
            Part::Num => out.push_str(&body),
            _ => {}
        }
    }
    let is_zero = !body.bytes().any(|c| (b'1'..=b'9').contains(&c));
    if negative && !is_zero {
        format!("-{}", out)
    } else {
        out
    }
}
