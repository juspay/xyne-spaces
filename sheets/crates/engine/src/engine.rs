//! Incremental calculation engine; a port of `packages/engine/src/engine.ts`.
//!
//! Dependencies are tracked in the direction recalculation needs them: "who
//! reads this cell?". A cell reference is one map entry; a range is a single
//! shared node however many cells it covers.

use std::cell::Cell as StdCell;
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};
use std::rc::Rc;

use crate::eval::{evaluate_cell, evaluate_formula, Ctx};
use crate::functions::{is_volatile, watches_visibility};
use crate::lexer::{MAX_COLS, MAX_ROWS};
use crate::parser::{parse, Node};
use crate::value::*;

/// A fast non-cryptographic hasher for integer keys (the FxHash mixing step).
#[derive(Default, Clone, Copy)]
pub struct Fx(u64);

impl Hasher for Fx {
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(b as u64);
        }
    }
    #[inline]
    fn write_u64(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    #[inline]
    fn write_u32(&mut self, v: u32) {
        self.write_u64(v as u64);
    }
    #[inline]
    fn write_usize(&mut self, v: usize) {
        self.write_u64(v as u64);
    }
    #[inline]
    fn finish(&self) -> u64 {
        // The multiply mixes upwards only, and cell keys differ mostly in their high bits
        // (row * 16384 + col); rotate so the table's bucket index comes from well-mixed bits.
        self.0.rotate_left(26)
    }
}

pub type FxMap<K, V> = HashMap<K, V, BuildHasherDefault<Fx>>;
pub type FxSet<K> = HashSet<K, BuildHasherDefault<Fx>>;

/// A cell's identity: sheet index in the high bits, `row * MAX_COLS + col` in the low 34.
pub type CellRef = u64;

#[inline]
pub fn key(row: u32, col: u32) -> u64 {
    row as u64 * MAX_COLS as u64 + col as u64
}
#[inline]
fn cref(sheet: u32, key: u64) -> CellRef {
    (sheet as u64) << 34 | key
}
#[inline]
pub fn split(c: CellRef) -> (u32, u32, u32) {
    let k = c & ((1 << 34) - 1);
    ((c >> 34) as u32, (k / MAX_COLS as u64) as u32, (k % MAX_COLS as u64) as u32)
}

type RangeKey = (u32, u32, u32, u32); // r1, c1, r2, c2

#[derive(Clone)]
enum Link {
    Cell(u32, u64),
    Range(u32, RangeKey),
    Name(Rc<str>),
}

pub struct Cell {
    pub row: u32,
    pub col: u32,
    pub value: Scalar,
    ast: Option<Rc<Node>>,
    /// This cell's registrations in the dependency index.
    links: Vec<Link>,
    /// Set on a cell that an array formula elsewhere filled in: the key of the cell holding that
    /// formula (always on the same sheet). Such a cell has a value but no content of its own.
    ghost: Option<u64>,
    /// On a formula cell whose result is an array: how far it reaches, in rows and columns.
    spill: Option<(u32, u32)>,
}

pub struct Sheet {
    name: String,
    /// Interned id of the lower-cased name.
    lower: u32,
    /// Cells in insertion order (iteration order is observable, e.g. CONCAT over a sparse range).
    pub slots: Vec<Option<Cell>>,
    index: FxMap<u64, u32>,
    pub live: usize,
    pub max_row: u32,
    pub max_col: u32,
    /// Rows that are hidden: bit 0 by hand, bit 1 by a filter.
    hidden: FxMap<u32, u8>,
    removed: bool,
}

impl Sheet {
    /// 0 when the row is shown; bit 0 set when hidden by hand, bit 1 when filtered out.
    #[inline]
    pub fn row_state(&self, row: u32) -> u8 {
        if self.hidden.is_empty() {
            0
        } else {
            self.hidden.get(&row).copied().unwrap_or(0)
        }
    }
    #[inline]
    pub fn value_ref(&self, row: u32, col: u32) -> Option<&Scalar> {
        self.index.get(&key(row, col)).and_then(|&i| self.slots[i as usize].as_ref()).map(|c| &c.value)
    }
    #[inline]
    pub fn value_at(&self, row: u32, col: u32) -> Scalar {
        self.value_ref(row, col).cloned().unwrap_or(Scalar::Empty)
    }
    fn cell(&self, k: u64) -> Option<&Cell> {
        self.index.get(&k).and_then(|&i| self.slots[i as usize].as_ref())
    }
    fn cell_mut(&mut self, k: u64) -> Option<&mut Cell> {
        match self.index.get(&k) {
            Some(&i) => self.slots[i as usize].as_mut(),
            None => None,
        }
    }
    fn remove(&mut self, k: u64) {
        if let Some(i) = self.index.remove(&k) {
            self.slots[i as usize] = None;
            self.live -= 1;
            // Reclaim tombstones once they dominate, keeping insertion order.
            if self.slots.len() > 1024 && self.slots.len() > self.live * 2 {
                self.slots.retain(|c| c.is_some());
                self.index.clear();
                for (i, c) in self.slots.iter().enumerate() {
                    let c = c.as_ref().unwrap();
                    self.index.insert(key(c.row, c.col), i as u32);
                }
            }
        }
    }
}

/// Readers of one cell or range: a short list until it grows, then a set.
enum Readers {
    /// The common case: exactly one formula reads the cell. No allocation.
    One(CellRef),
    Few(Vec<CellRef>),
    Many(FxSet<CellRef>),
}

impl Readers {
    fn insert(&mut self, c: CellRef) {
        match self {
            Readers::One(x) => {
                if *x != c {
                    *self = Readers::Few(vec![*x, c]);
                }
            }
            Readers::Few(v) => {
                if !v.contains(&c) {
                    v.push(c);
                    if v.len() > 24 {
                        *self = Readers::Many(v.iter().copied().collect());
                    }
                }
            }
            Readers::Many(s) => {
                s.insert(c);
            }
        }
    }
    fn remove(&mut self, c: CellRef) {
        match self {
            Readers::One(x) => {
                if *x == c {
                    *self = Readers::Few(Vec::new());
                }
            }
            Readers::Few(v) => {
                if let Some(i) = v.iter().position(|x| *x == c) {
                    v.swap_remove(i);
                }
            }
            Readers::Many(s) => {
                s.remove(&c);
            }
        }
    }
    fn is_empty(&self) -> bool {
        match self {
            Readers::One(_) => false,
            Readers::Few(v) => v.is_empty(),
            Readers::Many(s) => s.is_empty(),
        }
    }
    fn for_each(&self, f: &mut dyn FnMut(CellRef)) {
        match self {
            Readers::One(c) => f(*c),
            Readers::Few(v) => v.iter().for_each(|c| f(*c)),
            Readers::Many(s) => s.iter().for_each(|c| f(*c)),
        }
    }
}

/// Ranges narrower than this are indexed per column; wider ones are scanned.
const NARROW: u32 = 16;

/// Who reads what on one sheet, keyed by sheet name so it can exist before the sheet does.
#[derive(Default)]
struct DepIndex {
    cells: FxMap<u64, Readers>,
    ranges: FxMap<RangeKey, Readers>,
    by_col: FxMap<u32, Vec<RangeKey>>,
    wide: Vec<RangeKey>,
}

impl DepIndex {
    fn add_range(&mut self, rk: RangeKey, reader: CellRef) {
        if let Some(r) = self.ranges.get_mut(&rk) {
            r.insert(reader);
            return;
        }
        self.ranges.insert(rk, Readers::One(reader));
        if rk.3 - rk.1 < NARROW {
            for c in rk.1..=rk.3 {
                self.by_col.entry(c).or_default().push(rk);
            }
        } else {
            self.wide.push(rk);
        }
    }
    fn remove_range(&mut self, rk: RangeKey, reader: CellRef) {
        let Some(r) = self.ranges.get_mut(&rk) else { return };
        r.remove(reader);
        if !r.is_empty() {
            return;
        }
        self.ranges.remove(&rk);
        if rk.3 - rk.1 < NARROW {
            for c in rk.1..=rk.3 {
                if let Some(list) = self.by_col.get_mut(&c) {
                    if let Some(i) = list.iter().position(|x| *x == rk) {
                        list.swap_remove(i);
                    }
                    if list.is_empty() {
                        self.by_col.remove(&c);
                    }
                }
            }
        } else if let Some(i) = self.wide.iter().position(|x| *x == rk) {
            self.wide.swap_remove(i);
        }
    }
}

pub enum CellIn<'a> {
    Empty,
    Value(Scalar),
    Formula(&'a str),
}

#[derive(Default)]
pub struct Engine {
    /// Indexed by the caller's sheet handle. Removed sheets stay as tombstones.
    sheets: Vec<Option<Sheet>>,
    name_ids: HashMap<String, u32>,
    /// Lower-cased name id -> sheet handle.
    by_name: Vec<Option<u32>>,
    deps: Vec<DepIndex>,
    pub names: HashMap<String, Rc<Node>>,
    name_readers: HashMap<String, FxSet<CellRef>>,
    dirty: FxSet<CellRef>,
    volatile: FxSet<CellRef>,
    /// Formulas whose result depends on which rows are hidden.
    watchers: FxSet<CellRef>,
    /// Cells removed since the last recalc, reported so views can clear them.
    removed: Vec<CellRef>,
    /// Array formulas that could not lay out their result. They try again whenever room may have appeared.
    blocked: FxSet<CellRef>,
    pub date1904: bool,
    /// Current expression nesting, to stop runaway recursion.
    pub depth: StdCell<u32>,
}

impl Engine {
    pub fn new() -> Engine {
        Engine::default()
    }

    fn intern(&mut self, lower: &str) -> u32 {
        if let Some(&id) = self.name_ids.get(lower) {
            return id;
        }
        let id = self.by_name.len() as u32;
        self.name_ids.insert(lower.to_string(), id);
        self.by_name.push(None);
        self.deps.push(DepIndex::default());
        id
    }

    /// The live sheet a (lower-cased, interned) name refers to.
    #[inline]
    pub fn sheet_by_name(&self, name_id: u32) -> Option<u32> {
        self.by_name.get(name_id as usize).copied().flatten()
    }
    #[inline]
    pub fn sheet(&self, handle: u32) -> &Sheet {
        self.sheets[handle as usize].as_ref().unwrap()
    }
    fn live_sheet(&self, handle: u32) -> Option<&Sheet> {
        self.sheets.get(handle as usize).and_then(|s| s.as_ref()).filter(|s| !s.removed)
    }

    // ---------- structure ----------

    /// Add a sheet, or rename an existing one.
    pub fn set_sheet(&mut self, handle: u32, name: &str) {
        let lower = self.intern(&name.to_lowercase());
        if self.live_sheet(handle).is_some() {
            let old = self.sheet(handle).lower;
            if old == lower {
                return;
            }
            self.touch_readers(old);
            self.by_name[old as usize] = None;
            let sh = self.sheets[handle as usize].as_mut().unwrap();
            sh.name = name.to_string();
            sh.lower = lower;
        } else {
            if self.sheets.len() <= handle as usize {
                self.sheets.resize_with(handle as usize + 1, || None);
            }
            self.sheets[handle as usize] = Some(Sheet { name: name.to_string(), lower, slots: Vec::new(), index: FxMap::default(), live: 0, max_row: 0, max_col: 0, hidden: FxMap::default(), removed: false });
        }
        self.by_name[lower as usize] = Some(handle);
        // Formulas written against this name before it existed now resolve.
        self.touch_readers(lower);
        // The sheet's own formulas read "their" sheet under its new name.
        let own: Vec<u64> = self.sheet(handle).slots.iter().flatten().filter(|c| c.ast.is_some()).map(|c| key(c.row, c.col)).collect();
        for k in own {
            self.link(cref(handle, k));
        }
    }

    pub fn remove_sheet(&mut self, handle: u32) {
        if self.live_sheet(handle).is_none() {
            return;
        }
        self.clear_sheet(handle);
        let sh = self.sheets[handle as usize].as_mut().unwrap();
        sh.removed = true;
        let lower = sh.lower;
        self.by_name[lower as usize] = None;
        self.touch_readers(lower);
    }

    /// Drop every cell of a sheet; used before reloading it after rows or columns move.
    pub fn clear_sheet(&mut self, handle: u32) {
        if self.live_sheet(handle).is_none() {
            return;
        }
        let keys: Vec<u64> = self.sheet(handle).slots.iter().flatten().map(|c| key(c.row, c.col)).collect();
        for k in keys {
            let c = cref(handle, k);
            self.unlink(c);
            self.dirty.remove(&c);
            self.volatile.remove(&c);
            self.watchers.remove(&c);
            self.blocked.remove(&c);
            self.removed.push(c);
        }
        let sh = self.sheets[handle as usize].as_mut().unwrap();
        sh.slots.clear();
        sh.index.clear();
        sh.hidden.clear();
        sh.live = 0;
        sh.max_row = 0;
        sh.max_col = 0;
        let lower = sh.lower;
        self.touch_readers(lower);
    }

    fn parse(&mut self, formula: &str) -> Option<Node> {
        let mut ids = std::mem::take(&mut self.name_ids);
        let mut fresh = 0usize;
        let base = self.by_name.len();
        let node = parse(formula, &mut |lower: &str| match ids.get(lower) {
            Some(&id) => id,
            None => {
                let id = (base + fresh) as u32;
                fresh += 1;
                ids.insert(lower.to_string(), id);
                id
            }
        });
        self.name_ids = ids;
        for _ in 0..fresh {
            self.by_name.push(None);
            self.deps.push(DepIndex::default());
        }
        node.ok()
    }

    pub fn set_name(&mut self, name: &str, formula: Option<&str>) {
        let lower = name.to_lowercase();
        match formula {
            None => {
                self.names.remove(&lower);
            }
            Some(f) => {
                let node = self.parse(f).unwrap_or(Node::Err(E::Name));
                self.names.insert(lower.clone(), Rc::new(node));
            }
        }
        let readers: Vec<CellRef> = self.name_readers.get(&lower).map_or(Vec::new(), |s| s.iter().copied().collect());
        for c in readers {
            self.link(c); // the name's own references may have changed
            self.dirty.insert(c);
        }
    }

    // ---------- cells ----------

    pub fn set_cell(&mut self, handle: u32, row: u32, col: u32, input: CellIn) {
        if self.live_sheet(handle).is_none() || col >= MAX_COLS || row >= crate::lexer::MAX_ROWS {
            return;
        }
        let k = key(row, col);
        let c = cref(handle, k);
        let exists = self.sheet(handle).index.contains_key(&k);
        let ghost_of = self.sheet(handle).cell(k).and_then(|cell| cell.ghost);
        if matches!(input, CellIn::Empty | CellIn::Value(Scalar::Empty)) {
            // Nothing of the caller's is here; what an array formula filled in stays.
            if !exists || ghost_of.is_some() {
                return;
            }
            self.unlink(c);
            self.volatile.remove(&c);
            self.watchers.remove(&c);
            self.release(c);
            self.sheets[handle as usize].as_mut().unwrap().remove(k);
            self.dirty.insert(c); // still propagates to readers
            self.removed.push(c);
            self.retry_blocked();
            return;
        }
        if let Some(owner) = ghost_of {
            // Content typed over part of an array: the cell becomes the caller's, and the array no longer fits.
            self.dirty.insert(cref(handle, owner));
            self.sheets[handle as usize].as_mut().unwrap().cell_mut(k).unwrap().ghost = None;
        }
        if exists {
            self.unlink(c);
            self.volatile.remove(&c);
            self.watchers.remove(&c);
            self.release(c);
        } else {
            let sh = self.sheets[handle as usize].as_mut().unwrap();
            sh.index.insert(k, sh.slots.len() as u32);
            sh.slots.push(Some(Cell { row, col, value: Scalar::Empty, ast: None, links: Vec::new(), ghost: None, spill: None }));
            sh.live += 1;
            sh.max_row = sh.max_row.max(row);
            sh.max_col = sh.max_col.max(col);
        }
        match input {
            CellIn::Formula(f) => {
                let node = self.parse(f);
                let cell = self.sheets[handle as usize].as_mut().unwrap().cell_mut(k).unwrap();
                match node {
                    Some(nd) => {
                        cell.ast = Some(Rc::new(nd));
                        self.link(c);
                    }
                    None => {
                        cell.ast = None;
                        cell.value = Scalar::Err(E::Error);
                    }
                }
            }
            CellIn::Value(v) => {
                let cell = self.sheets[handle as usize].as_mut().unwrap().cell_mut(k).unwrap();
                cell.ast = None;
                cell.value = v;
            }
            CellIn::Empty => {}
        }
        self.dirty.insert(c);
    }

    /// Say that a row is hidden or shown again: by hand (layer 0) or by a filter (layer 1).
    pub fn set_row_hidden(&mut self, handle: u32, row: u32, layer: u8, hidden: bool) {
        if self.live_sheet(handle).is_none() || layer > 1 {
            return;
        }
        let sh = self.sheets[handle as usize].as_mut().unwrap();
        let before = sh.hidden.get(&row).copied().unwrap_or(0);
        let after = if hidden { before | (1 << layer) } else { before & !(1 << layer) };
        if after == before {
            return;
        }
        if after == 0 {
            sh.hidden.remove(&row);
        } else {
            sh.hidden.insert(row, after);
        }
        for &c in self.watchers.iter() {
            self.dirty.insert(c);
        }
    }

    pub fn get_value(&self, handle: u32, row: u32, col: u32) -> Scalar {
        self.live_sheet(handle).map_or(Scalar::Empty, |s| s.value_at(row, col))
    }

    /// Evaluate a one-off formula against the current state.
    pub fn evaluate(&mut self, handle: u32, formula: &str, row: u32, col: u32) -> Scalar {
        if self.live_sheet(handle).is_none() {
            return Scalar::Err(E::Ref);
        }
        match self.parse(formula) {
            None => Scalar::Err(E::Error),
            Some(node) => evaluate_cell(&node, &Ctx { eng: self, sheet: self.sheet(handle).lower, row, col, name_depth: 0 }),
        }
    }

    // ---------- dependency index ----------

    fn unlink(&mut self, c: CellRef) {
        let (handle, row, col) = split(c);
        let Some(cell) = self.sheets[handle as usize].as_mut().and_then(|s| s.cell_mut(key(row, col))) else { return };
        let links = std::mem::take(&mut cell.links);
        for link in links {
            match link {
                Link::Cell(name, k) => {
                    let idx = &mut self.deps[name as usize];
                    if let Some(r) = idx.cells.get_mut(&k) {
                        r.remove(c);
                        if r.is_empty() {
                            idx.cells.remove(&k);
                        }
                    }
                }
                Link::Range(name, rk) => self.deps[name as usize].remove_range(rk, c),
                Link::Name(n) => {
                    if let Some(set) = self.name_readers.get_mut(&*n) {
                        set.remove(&c);
                    }
                }
            }
        }
    }

    /// Register the cell as a reader of everything its formula mentions.
    fn link(&mut self, c: CellRef) {
        self.unlink(c);
        let (handle, row, col) = split(c);
        let k = key(row, col);
        let sh = self.sheets[handle as usize].as_ref().unwrap();
        let own = sh.lower;
        let Some(ast) = sh.cell(k).and_then(|cell| cell.ast.clone()) else {
            self.volatile.remove(&c);
            self.watchers.remove(&c);
            return;
        };
        let mut links: Vec<Link> = Vec::new();
        let mut is_volatile_cell = false;
        let mut watches = false;
        collect(&ast, 0, own, &self.names, &mut links, &mut is_volatile_cell, &mut watches);
        if watches {
            self.watchers.insert(c);
        } else {
            self.watchers.remove(&c);
        }
        for link in &links {
            match link {
                Link::Cell(name, ck) => match self.deps[*name as usize].cells.get_mut(ck) {
                    Some(r) => r.insert(c),
                    None => {
                        self.deps[*name as usize].cells.insert(*ck, Readers::One(c));
                    }
                },
                Link::Range(name, rk) => self.deps[*name as usize].add_range(*rk, c),
                Link::Name(n) => {
                    self.name_readers.entry(n.to_string()).or_default().insert(c);
                }
            }
        }
        self.sheets[handle as usize].as_mut().unwrap().cell_mut(k).unwrap().links = links;
        if is_volatile_cell {
            self.volatile.insert(c);
        } else {
            self.volatile.remove(&c);
        }
    }

    /// Mark dirty every formula that reads anything on the named sheet.
    fn touch_readers(&mut self, lower: u32) {
        let idx = &self.deps[lower as usize];
        let dirty = &mut self.dirty;
        for r in idx.cells.values().chain(idx.ranges.values()) {
            r.for_each(&mut |c| {
                dirty.insert(c);
            });
        }
    }

    fn readers_of(&self, c: CellRef, out: &mut Vec<CellRef>) {
        let (handle, row, col) = split(c);
        let Some(sh) = self.sheets[handle as usize].as_ref() else { return };
        let idx = &self.deps[sh.lower as usize];
        if let Some(direct) = idx.cells.get(&key(row, col)) {
            direct.for_each(&mut |r| out.push(r));
        }
        let mut scan = |list: &[RangeKey]| {
            for rk in list {
                if row >= rk.0 && row <= rk.2 && col >= rk.1 && col <= rk.3 {
                    idx.ranges[rk].for_each(&mut |r| out.push(r));
                }
            }
        };
        if let Some(list) = idx.by_col.get(&col) {
            scan(list);
        }
        scan(&idx.wide);
    }

    // ---------- arrays that fill other cells ----------

    /// Give back every cell an array formula filled in. Their readers recalculate, and blocked arrays get another try.
    fn release(&mut self, c: CellRef) {
        self.blocked.remove(&c);
        let (handle, row, col) = split(c);
        let anchor = key(row, col);
        let Some(sh) = self.sheets[handle as usize].as_mut() else { return };
        let Some((rows, cols)) = sh.cell_mut(anchor).and_then(|cell| cell.spill.take()) else { return };
        let mut freed = false;
        for r in 0..rows {
            for cc in 0..cols {
                if r == 0 && cc == 0 {
                    continue;
                }
                let k = key(row + r, col + cc);
                if sh.cell(k).map_or(true, |g| g.ghost != Some(anchor)) {
                    continue;
                }
                sh.remove(k);
                let g = cref(handle, k);
                self.dirty.insert(g);
                self.removed.push(g);
                freed = true;
            }
        }
        if freed {
            self.retry_blocked();
        }
    }

    fn retry_blocked(&mut self) {
        for &b in self.blocked.iter() {
            self.dirty.insert(b);
        }
    }

    /// Lay an array out from its formula's cell. Returns what the formula's own cell shows: the
    /// top-left element, or #SPILL! when the array does not fit.
    fn fill(&mut self, c: CellRef, array: Vec<Vec<Scalar>>) -> Scalar {
        let (handle, row, col) = split(c);
        let anchor = key(row, col);
        let rows = array.len() as u32;
        let cols = array.first().map_or(0, |r| r.len()) as u32;
        let mut fits = row as u64 + rows as u64 <= MAX_ROWS as u64 && col as u64 + cols as u64 <= MAX_COLS as u64;
        let mut taken: Vec<(u64, u64)> = Vec::new();
        if fits {
            let sh = self.sheet(handle);
            'scan: for r in 0..rows {
                for cc in 0..cols {
                    if r == 0 && cc == 0 {
                        continue;
                    }
                    let k = key(row + r, col + cc);
                    let Some(at) = sh.cell(k) else { continue };
                    match at.ghost {
                        Some(owner) if owner == anchor => {}
                        // Another array's cell, and this one has the better claim.
                        Some(owner) if owner > anchor => taken.push((k, owner)),
                        // Someone's own content is in the way, or another array's that has the better claim.
                        _ => {
                            fits = false;
                            break 'scan;
                        }
                    }
                }
            }
        }
        if !fits {
            self.release(c);
            self.blocked.insert(c);
            return Scalar::Err(E::Spill);
        }
        // Cells taken from an array with the weaker claim: that array runs again and finds itself blocked.
        for &(k, owner) in &taken {
            self.dirty.insert(cref(handle, owner));
            self.sheets[handle as usize].as_mut().unwrap().cell_mut(k).unwrap().ghost = Some(anchor);
        }
        let before = self.sheet(handle).cell(anchor).and_then(|cell| cell.spill);
        if let Some((br, bc)) = before {
            if br > rows || bc > cols {
                // The array shrank: give back what it no longer covers.
                for r in 0..br {
                    for cc in 0..bc {
                        if r < rows && cc < cols {
                            continue;
                        }
                        let k = key(row + r, col + cc);
                        let sh = self.sheets[handle as usize].as_mut().unwrap();
                        if sh.cell(k).map_or(true, |g| g.ghost != Some(anchor)) {
                            continue;
                        }
                        sh.remove(k);
                        let g = cref(handle, k);
                        self.dirty.insert(g);
                        self.removed.push(g);
                    }
                }
                self.retry_blocked();
            }
        }
        self.sheets[handle as usize].as_mut().unwrap().cell_mut(anchor).unwrap().spill = Some((rows, cols));
        self.blocked.remove(&c);
        for r in 0..rows {
            for cc in 0..cols {
                if r == 0 && cc == 0 {
                    continue;
                }
                let (gr, gc) = (row + r, col + cc);
                let k = key(gr, gc);
                let value = array[r as usize].get(cc as usize).cloned().unwrap_or(Scalar::Empty);
                let sh = self.sheets[handle as usize].as_mut().unwrap();
                match sh.cell_mut(k) {
                    Some(g) => {
                        if !scalar_equals(&g.value, &value) {
                            self.dirty.insert(cref(handle, k));
                        }
                        g.value = value;
                    }
                    None => {
                        sh.index.insert(k, sh.slots.len() as u32);
                        sh.slots.push(Some(Cell { row: gr, col: gc, value, ast: None, links: Vec::new(), ghost: Some(anchor), spill: None }));
                        sh.live += 1;
                        sh.max_row = sh.max_row.max(gr);
                        sh.max_col = sh.max_col.max(gc);
                        self.dirty.insert(cref(handle, k));
                    }
                }
            }
        }
        match array[0].first() {
            Some(Scalar::Empty) | None => Scalar::Num(0.0),
            Some(v) => v.clone(),
        }
    }

    // ---------- recalculation ----------

    /// Bring every value up to date and report what changed.
    ///
    /// 1. Flood from the edited cells along reader edges to find the affected set.
    /// 2. Order it topologically (Kahn) so each formula runs once, after its inputs.
    /// 3. Whatever cannot be ordered sits on, or downstream of, a cycle.
    ///
    /// Then again, for as long as a round changed what some array fills in.
    pub fn recalc(&mut self) -> Vec<CellRef> {
        let mut changed = self.round(true);
        // An array that keeps growing by reading itself would never settle; stop it.
        let mut n = 0;
        while !self.dirty.is_empty() && n < 50 {
            changed.extend(self.round(false));
            n += 1;
        }
        changed
    }

    fn round(&mut self, first: bool) -> Vec<CellRef> {
        let volatile: Vec<CellRef> = if first { self.volatile.iter().copied().collect() } else { Vec::new() };
        let mut nodes: Vec<CellRef> = Vec::with_capacity(self.dirty.len() + volatile.len());

        let mut ids: FxMap<CellRef, u32> = FxMap::default();
        ids.reserve(self.dirty.len() + volatile.len());
        for &c in self.dirty.iter().chain(volatile.iter()) {
            if !ids.contains_key(&c) {
                ids.insert(c, nodes.len() as u32);
                nodes.push(c);
            }
        }
        let seeds = nodes.len();
        self.dirty.clear();
        let removed = std::mem::take(&mut self.removed);

        // Edges in compressed form: node i's readers are edges[starts[i]..starts[i + 1]].
        let mut starts: Vec<u32> = Vec::with_capacity(nodes.len() + 1);
        let mut edges: Vec<u32> = Vec::new();
        let mut indegree: Vec<u32> = vec![0; nodes.len()];
        let mut readers: Vec<CellRef> = Vec::new();
        let mut i = 0;
        while i < nodes.len() {
            starts.push(edges.len() as u32);
            readers.clear();
            self.readers_of(nodes[i], &mut readers);
            if readers.len() > 1 {
                readers.sort_unstable();
                readers.dedup();
            }
            for &r in &readers {
                let id = match ids.get(&r) {
                    Some(&id) => id,
                    None => {
                        let id = nodes.len() as u32;
                        ids.insert(r, id);
                        nodes.push(r);
                        indegree.push(0);
                        id
                    }
                };
                indegree[id as usize] += 1;
                edges.push(id);
            }
            i += 1;
        }
        starts.push(edges.len() as u32);
        drop(ids);

        let mut changed: Vec<CellRef> = Vec::with_capacity(nodes.len() + removed.len());
        let mut ready: Vec<u32> = (0..nodes.len() as u32).filter(|&i| indegree[i as usize] == 0).collect();
        let mut done = 0;
        let mut at = 0;
        while at < ready.len() {
            let id = ready[at] as usize;
            at += 1;
            done += 1;
            let c = nodes[id];
            let (handle, row, col) = split(c);
            let k = key(row, col);
            let ast = self.sheets[handle as usize].as_ref().and_then(|s| s.cell(k)).and_then(|cell| cell.ast.clone());
            match ast {
                Some(ast) => {
                    let (one, array) = evaluate_formula(&ast, &Ctx { eng: self, sheet: self.sheet(handle).lower, row, col, name_depth: 0 });
                    let value = match array {
                        Some(a) => self.fill(c, a),
                        None => {
                            if self.blocked.contains(&c) || self.sheet(handle).cell(k).map_or(false, |cell| cell.spill.is_some()) {
                                self.release(c);
                            }
                            one
                        }
                    };
                    let cell = self.sheets[handle as usize].as_mut().unwrap().cell_mut(k).unwrap();
                    if id < seeds || !scalar_equals(&cell.value, &value) {
                        changed.push(c);
                    }
                    cell.value = value;
                }
                None => changed.push(c),
            }
            for e in starts[id]..starts[id + 1] {
                let r = edges[e as usize] as usize;
                indegree[r] -= 1;
                if indegree[r] == 0 {
                    ready.push(r as u32);
                }
            }
        }
        if done < nodes.len() {
            for (id, &c) in nodes.iter().enumerate() {
                if indegree[id] > 0 {
                    let (handle, row, col) = split(c);
                    if let Some(cell) = self.sheets[handle as usize].as_mut().and_then(|s| s.cell_mut(key(row, col))) {
                        cell.value = Scalar::Err(E::Cycle);
                    }
                    changed.push(c);
                }
            }
        }
        changed.extend(removed);
        changed
    }
}

/// Walk a formula, recording what it reads. Names are transparent: the cell also reads whatever they refer to.
fn collect(node: &Node, depth: u32, own: u32, names: &HashMap<String, Rc<Node>>, out: &mut Vec<Link>, volatile: &mut bool, watches: &mut bool) {
    match node {
        Node::Cell { sheet, row, col } => out.push(Link::Cell(sheet.unwrap_or(own), key(*row, *col))),
        Node::Range { sheet, r1, c1, r2, c2 } => out.push(Link::Range(sheet.unwrap_or(own), (*r1, *c1, *r2, *c2))),
        Node::Name(name) => {
            out.push(Link::Name(name.clone()));
            if depth < 8 {
                if let Some(def) = names.get(&**name) {
                    collect(def, depth + 1, own, names, out, volatile, watches);
                }
            }
        }
        Node::Call { f, args } => {
            if f.map_or(false, is_volatile) {
                *volatile = true;
            }
            if f.map_or(false, watches_visibility) {
                *watches = true;
            }
            for a in args.iter().flatten() {
                collect(a, depth, own, names, out, volatile, watches);
            }
        }
        Node::Neg(x) | Node::Plus(x) | Node::Percent(x) => collect(x, depth, own, names, out, volatile, watches),
        Node::Binary(_, l, r) => {
            collect(l, depth, own, names, out, volatile, watches);
            collect(r, depth, own, names, out, volatile, watches);
        }
        Node::Array(rows) => {
            for n in rows.iter().flatten() {
                collect(n, depth, own, names, out, volatile, watches);
            }
        }
        _ => {}
    }
}
