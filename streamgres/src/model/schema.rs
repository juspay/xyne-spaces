//! Table schema: the catalog, tables, and columns.
//!
//! The schema has one authoritative home — the [`Catalog`] — and resolves by
//! name at every level: the catalog maps table names to [`DbTable`]s, and
//! each table maps column names to [`DbColumn`]s. Queries reference their
//! table **by name**; nothing else carries schema copies, so a migration
//! cannot leave two halves of the engine disagreeing about what a table
//! looks like.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;

use super::row::{RowData, RowSchema};

use super::value::{Value, ValueType};

/// The name of a table, as its own type so it can never be confused with
/// the other strings the engine passes around (subscription ids, column
/// names).
///
/// Constructed from any string-ish value; compares, orders, and hashes
/// exactly like the underlying name, maps keyed by `TableName` accept a
/// plain `&str` for lookups, and it compares directly against string
/// literals. The name is shared, so a clone is a reference count and the
/// rows of a table carry their table's name without copying it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct TableName(Arc<str>);

impl TableName {
    /// The name as a borrowed string slice.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The name of table `table` in PostgreSQL schema `schema`: bare in
    /// `public` (`tickets`), `schema.table` elsewhere
    /// (`billing.invoices`), and both double-quoted as SQL quotes them
    /// when either holds a `.` or a `"` (`"public"."a.b"`). No two
    /// tables share a name: a quoted name starts with `"`, which the
    /// others never hold, and a bare name has no dot where
    /// `schema.table` has one. [`TableName::source`] is its inverse.
    pub fn of(schema: &str, table: &str) -> TableName {
        let plain = |name: &str| !name.contains(['.', '"']);
        let name = if !plain(schema) || !plain(table) {
            format!("{}.{}", quote_ident(schema), quote_ident(table))
        } else if schema == "public" {
            table.to_owned()
        } else {
            format!("{schema}.{table}")
        };
        TableName::from(name)
    }

    /// The PostgreSQL schema and table this name stands for: the exact
    /// inverse of [`TableName::of`].
    ///
    /// - `tickets` → (`public`, `tickets`)
    /// - `billing.invoices` → (`billing`, `invoices`)
    /// - `"public"."a.b"` → (`public`, `a.b`)
    ///
    /// A name built by hand rather than by [`TableName::of`] still gets an
    /// answer: unquoted, it splits at the first dot (`a.b.c` → (`a`, `b.c`));
    /// starting with a quote it never closes, it is a bare name in `public`.
    pub fn source(&self) -> (Cow<'_, str>, Cow<'_, str>) {
        if let Some((schema, table)) = unquoted_pair(&self.0) {
            return (Cow::Owned(schema), Cow::Owned(table));
        }
        match self.0.split_once('.') {
            Some((schema, table)) if !self.0.starts_with('"') => {
                (Cow::Borrowed(schema), Cow::Borrowed(table))
            }
            _ => (Cow::Borrowed("public"), Cow::Borrowed(&self.0)),
        }
    }
}

/// `name` double-quoted, with each `"` in it doubled: an SQL identifier,
/// and each part of a [`TableName`] that needs quoting. The one quoting
/// rule, so table names and the SQL built from them always agree.
pub fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// The schema and table of a name of the form `"schema"."table"`.
fn unquoted_pair(name: &str) -> Option<(String, String)> {
    let (schema, rest) = unquoted(name)?;
    let (table, rest) = unquoted(rest.strip_prefix('.')?)?;
    rest.is_empty().then_some((schema, table))
}

/// The identifier a double-quoted `text` starts with, and what follows
/// its closing quote.
fn unquoted(text: &str) -> Option<(String, &str)> {
    let mut chars = text.strip_prefix('"')?.char_indices();
    let mut name = String::new();
    while let Some((index, c)) = chars.next() {
        if c != '"' {
            name.push(c);
            continue;
        }
        let after = &text[index + 2..];
        if after.starts_with('"') {
            name.push('"');
            chars.next();
        } else {
            return Some((name, after));
        }
    }
    None
}

impl From<&str> for TableName {
    /// Wraps a borrowed name.
    fn from(name: &str) -> Self {
        TableName(Arc::from(name))
    }
}

impl From<String> for TableName {
    /// Wraps an owned name.
    fn from(name: String) -> Self {
        TableName(Arc::from(name))
    }
}

impl std::borrow::Borrow<str> for TableName {
    /// Lets maps keyed by [`TableName`] be queried with a plain `&str`.
    fn borrow(&self) -> &str {
        &self.0
    }
}

impl PartialEq<str> for TableName {
    /// Compares against a bare string name.
    fn eq(&self, other: &str) -> bool {
        &*self.0 == other
    }
}

impl PartialEq<&str> for TableName {
    /// Compares against a bare string name.
    fn eq(&self, other: &&str) -> bool {
        &*self.0 == *other
    }
}

impl std::fmt::Display for TableName {
    /// Renders as the bare name, honoring width/alignment format flags.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.pad(&self.0)
    }
}

/// The name of a column, as its own type so it can never be confused with
/// the other strings the engine passes around (table names, subscription
/// ids).
///
/// Constructed from any string-ish value; compares, orders, and hashes
/// exactly like the underlying name, maps keyed by `ColumnName` accept a
/// plain `&str` for lookups, and it compares directly against string
/// literals. The name is shared, so a row image (a map keyed by column
/// name) is cloned without allocating a name per column, and decoders take
/// their names from the catalog instead of allocating one per row.
///
/// # Composite names
///
/// A join on several columns at once — `(org_id, ticket_id)` on one side
/// against `(org_id, id)` on the other — is keyed by a **composite** name
/// ([`ColumnName::composite`]): one name standing for the list of
/// columns, so every structure keyed by a column name (an edge's
/// columns, a restriction leaf, a value index, a routing index) carries
/// a composite key without knowing it. A row has no column of that
/// name; the key's value is computed from the row where a column's value
/// would be read ([`ColumnName::of`]): the component values as one
/// [`Value::List`], the way a hash join hashes its key columns together
/// and a composite index concatenates them, and never stored in the row.
/// The name is a `NUL` followed by the parts joined by `NUL`s — a byte no
/// PostgreSQL identifier can contain — so a composite name never collides
/// with a column, survives every round trip through a `&str`, and is
/// told from a column by its first byte. It renders as `(a,b)`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ColumnName(Arc<str>);

/// What marks a composite name and joins its parts: a byte no identifier
/// holds.
const PART_SEPARATOR: char = '\0';

impl ColumnName {
    /// The name as a borrowed string slice.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The name standing for `parts` joined on together; the one part's
    /// own name when there is only one, so a single-column key is the
    /// column itself and costs nothing new. The parser never asks for an
    /// empty key (a join without columns is refused there); asked for
    /// one, this returns the empty plain name, which matches no column.
    pub fn composite<I>(parts: I) -> ColumnName
    where
        I: IntoIterator,
        I::Item: AsRef<str>,
    {
        let parts: Vec<I::Item> = parts.into_iter().collect();
        debug_assert!(
            !parts.is_empty(),
            "a composite key needs at least one column"
        );
        if parts.len() == 1 {
            return ColumnName::from(parts[0].as_ref());
        }
        let mut name = String::new();
        for part in &parts {
            name.push(PART_SEPARATOR);
            name.push_str(part.as_ref());
        }
        ColumnName(Arc::from(name))
    }

    /// Whether the name stands for several columns.
    pub fn is_composite(&self) -> bool {
        self.0.starts_with(PART_SEPARATOR)
    }

    /// The columns the name stands for: the name itself for a plain
    /// column, the parts in order for a composite.
    pub fn parts(&self) -> impl Iterator<Item = &str> {
        self.0
            .strip_prefix(PART_SEPARATOR)
            .unwrap_or(&self.0)
            .split(PART_SEPARATOR)
    }

    /// The row's value under this name: the column's value, borrowed, for
    /// a plain column (`None` when the row lacks the column); for a
    /// composite, the components as one [`Value::List`], each folded to
    /// its equality key so `(1, 'a')` and `(1.0, 'a')` are one key, and
    /// `None` when any component is `NULL` or missing — a key with a
    /// `NULL` in it joins nothing, as PostgreSQL's does.
    pub fn of<'r>(&self, row: &'r RowData) -> Option<Cow<'r, Value>> {
        if !self.is_composite() {
            return row.get(self).map(Cow::Borrowed);
        }
        let mut components = Vec::with_capacity(2);
        for part in self.parts() {
            components.push(row.get(part)?.equality_key()?);
        }
        Some(Cow::Owned(Value::List(components)))
    }
}

impl From<&str> for ColumnName {
    /// Wraps a borrowed name.
    fn from(name: &str) -> Self {
        ColumnName(Arc::from(name))
    }
}

impl From<String> for ColumnName {
    /// Wraps an owned name.
    fn from(name: String) -> Self {
        ColumnName(Arc::from(name))
    }
}

impl AsRef<str> for ColumnName {
    /// The name as a string slice.
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl std::borrow::Borrow<str> for ColumnName {
    /// Lets maps keyed by [`ColumnName`] be queried with a plain `&str`.
    fn borrow(&self) -> &str {
        &self.0
    }
}

impl PartialEq<str> for ColumnName {
    /// Compares against a bare string name.
    fn eq(&self, other: &str) -> bool {
        &*self.0 == other
    }
}

impl PartialEq<&str> for ColumnName {
    /// Compares against a bare string name.
    fn eq(&self, other: &&str) -> bool {
        &*self.0 == *other
    }
}

impl std::fmt::Display for ColumnName {
    /// Renders as the bare name, honoring width/alignment format flags; a
    /// composite as its parts in parentheses, `(a,b)`.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.is_composite() {
            let parts: Vec<&str> = self.parts().collect();
            return f.pad(&format!("({})", parts.join(",")));
        }
        f.pad(&self.0)
    }
}

/// A column: the table it belongs to, its name, and its static type.
///
/// `table` is stamped by [`DbTable::new`] when the column joins a table —
/// build columns with [`DbColumn::new`] (unqualified) and let the table
/// qualify them, so a column and its owning table can never disagree.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct DbColumn {
    pub table: TableName,
    pub name: ColumnName,
    pub r#type: ValueType,
    /// The OID of the column's type at the source, its base type for a
    /// domain; 0 when the column was declared by hand.
    pub type_oid: u32,
    /// For an array column, the OID of its element type; 0 otherwise or
    /// when it is not known.
    pub element_oid: u32,
    /// Whether the column's declared type is a domain. Postgres reports its
    /// base type in a result description, matching `type_oid` above.
    pub is_domain: bool,
}

/// A table: its name, its columns resolvable by name, and the names of the
/// columns forming the primary key (in declaration order — the first pkey
/// entry drives the default `ORDER BY`).
///
/// `pkey` entries reference `columns` by name — the constructor enforces
/// that, along with uniqueness, so a `DbTable` built through [`DbTable::new`]
/// is always internally consistent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbTable {
    pub name: TableName,
    pub pkey: Vec<ColumnName>,
    pub columns: HashMap<ColumnName, DbColumn>,
    /// The layout every row decoded from this table shares: the key
    /// columns first, the rest by name.
    row_schema: Arc<RowSchema>,
    /// The layout of the table's keys: the key columns, in order.
    key_schema: Arc<RowSchema>,
    /// What the transport writes around the values of a row on
    /// `row_schema`, worked out once for the table.
    put_plan: Arc<PutPlan>,
}

/// The part of a row's `rowsPatch` put that depends on its table and not
/// on the row: `{"op":"put","tableName":…,"value":{` and, for each column
/// of the table's row layout in its order, the column's name as a JSON
/// key followed by `:` (and preceded by `,` after the first) with the
/// type the column declares. A row on that layout is then written as the
/// head, each column's key bytes and value, and `}}`, with no lookup or
/// escaping per cell (`client::wire::write_put`). Built by
/// [`DbTable::new`], so once per table when the catalog is read and once
/// more when a migration adds the table or a column to it.
#[derive(Debug, PartialEq, Eq)]
pub struct PutPlan {
    head: Box<[u8]>,
    columns: Box<[(Box<[u8]>, ValueType)]>,
}

impl PutPlan {
    /// The plan for rows of `table` laid out on `layout`, whose names
    /// are all keys of `columns`.
    fn new(table: &TableName, layout: &RowSchema, columns: &HashMap<ColumnName, DbColumn>) -> Self {
        let mut head = b"{\"op\":\"put\",\"tableName\":".to_vec();
        json_string(&mut head, table.as_str());
        head.extend_from_slice(b",\"value\":{");
        let columns = layout
            .names()
            .iter()
            .enumerate()
            .map(|(index, name)| {
                let mut key = Vec::with_capacity(name.as_str().len() + 4);
                if index > 0 {
                    key.push(b',');
                }
                json_string(&mut key, name.as_str());
                key.push(b':');
                let declared = columns
                    .get(name)
                    .map(|column| column.r#type.clone())
                    .expect("a table's row layout is made of its columns");
                (key.into_boxed_slice(), declared)
            })
            .collect();
        PutPlan {
            head: head.into_boxed_slice(),
            columns,
        }
    }

    /// `{"op":"put","tableName":…,"value":{`.
    pub fn head(&self) -> &[u8] {
        &self.head
    }

    /// Per column of the row layout, in its order: the JSON key bytes
    /// written before the value, and the type the column declares.
    pub fn columns(&self) -> &[(Box<[u8]>, ValueType)] {
        &self.columns
    }
}

/// Append `text` as a JSON string.
fn json_string(out: &mut Vec<u8>, text: &str) {
    serde_json::to_writer(&mut *out, text).expect("a string always serializes into a Vec");
}

/// The authoritative set of table schemas, by name.
///
/// The parser resolves and validates statements against it; anything else
/// needing schema (initial result sets, type checks) looks tables up here
/// rather than carrying copies.
#[derive(Debug, Clone, Default)]
pub struct Catalog {
    tables: HashMap<TableName, DbTable>,
    money_scale: u8,
}

impl Catalog {
    /// Build a catalog from table definitions, indexed by table name.
    pub fn new(tables: impl IntoIterator<Item = DbTable>) -> Self {
        Catalog {
            tables: tables
                .into_iter()
                .map(|table| (table.name.clone(), table))
                .collect(),
            money_scale: 2,
        }
    }

    /// The `lc_monetary` fraction digits of the source database.
    pub fn money_scale(&self) -> u8 {
        self.money_scale
    }

    /// This catalog with the source's money scale.
    pub fn with_money_scale(mut self, scale: u8) -> Self {
        self.money_scale = scale;
        self
    }

    /// The schema of table `name`, if the catalog contains it.
    pub fn table(&self, name: &str) -> Option<&DbTable> {
        self.tables.get(name)
    }

    /// The table PostgreSQL knows as `table` in schema `schema`, if the
    /// catalog contains it: for a caller that has the two apart, such as
    /// the change feed or a client naming tables by schema and table,
    /// and never needs [`TableName::of`]'s single-string form.
    pub fn table_by_source(&self, schema: &str, table: &str) -> Option<&DbTable> {
        self.tables.get(TableName::of(schema, table).as_str())
    }

    /// Every table, in no particular order.
    pub fn tables(&self) -> impl Iterator<Item = &DbTable> {
        self.tables.values()
    }
}

impl DbColumn {
    /// An unqualified column definition; [`DbTable::new`] fills in `table`.
    pub fn new(name: impl Into<ColumnName>, r#type: ValueType) -> Self {
        DbColumn {
            table: TableName::from(""),
            name: name.into(),
            r#type,
            type_oid: 0,
            element_oid: 0,
            is_domain: false,
        }
    }

    /// This column with its source type's OID.
    pub fn with_type_oid(mut self, type_oid: u32) -> Self {
        self.type_oid = type_oid;
        self
    }

    /// This column with its array element type's OID.
    pub fn with_element_oid(mut self, element_oid: u32) -> Self {
        self.element_oid = element_oid;
        self
    }

    /// This column flagged as a domain over its base type.
    pub fn with_is_domain(mut self, is_domain: bool) -> Self {
        self.is_domain = is_domain;
        self
    }
}

impl std::fmt::Display for DbTable {
    /// One line for the log: the table, its key, and every column with
    /// its type in row-layout order (the key columns first, the rest by
    /// name).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let key: Vec<&str> = self.pkey.iter().map(ColumnName::as_str).collect();
        write!(
            f,
            "`{}` key ({}), {} columns:",
            self.name,
            key.join(", "),
            self.columns.len()
        )?;
        for name in self.row_schema.names() {
            match self.columns.get(name) {
                Some(column) => write!(f, " {name} {:?}", column.r#type)?,
                None => write!(f, " {name}")?,
            }
        }
        Ok(())
    }
}

impl DbTable {
    /// The layout of this table's rows: the key columns first, the rest
    /// by name; every row decoded from the table shares it.
    pub fn row_schema(&self) -> &Arc<RowSchema> {
        &self.row_schema
    }

    /// The layout of this table's keys: the key columns, in order.
    pub fn key_schema(&self) -> &Arc<RowSchema> {
        &self.key_schema
    }

    /// Build a table, enforcing the schema invariants.
    ///
    /// # Panics
    ///
    /// On a duplicate column name, a duplicate pkey name, or a pkey name
    /// that is not in `columns` — a broken schema definition is a
    /// programming error, not a runtime condition.
    pub fn new(
        name: impl Into<TableName>,
        pkey: impl IntoIterator<Item = impl Into<ColumnName>>,
        columns: Vec<DbColumn>,
    ) -> Self {
        let name = name.into();
        let pkey: Vec<ColumnName> = pkey.into_iter().map(Into::into).collect();

        let mut by_name: HashMap<ColumnName, DbColumn> = HashMap::with_capacity(columns.len());
        for mut column in columns {
            column.table = name.clone();
            let column_name = column.name.clone();
            assert!(
                by_name.insert(column_name.clone(), column).is_none(),
                "table `{name}`: column `{column_name}` declared twice"
            );
        }
        for (index, key) in pkey.iter().enumerate() {
            assert!(
                by_name.contains_key(key),
                "table `{name}`: pkey column `{key}` is not in the column list"
            );
            assert!(
                !pkey[..index].contains(key),
                "table `{name}`: pkey column `{key}` declared twice"
            );
        }

        let mut rest: Vec<ColumnName> = by_name
            .keys()
            .filter(|column| !pkey.contains(column))
            .cloned()
            .collect();
        rest.sort_by(|a, b| a.as_str().cmp(b.as_str()));
        let row_schema = RowSchema::new(pkey.iter().cloned().chain(rest));
        let key_schema = RowSchema::new(pkey.iter().cloned());
        let put_plan = Arc::new(PutPlan::new(&name, &row_schema, &by_name));
        DbTable {
            name,
            pkey,
            columns: by_name,
            row_schema,
            key_schema,
            put_plan,
        }
    }

    /// The bytes and types the transport writes around the values of a
    /// row on [`DbTable::row_schema`].
    pub fn put_plan(&self) -> &PutPlan {
        &self.put_plan
    }

    /// The definition of column `name`, if the table declares it.
    pub fn column(&self, name: &str) -> Option<&DbColumn> {
        self.columns.get(name)
    }

    /// Is `name` one of the primary-key columns?
    pub fn is_pkey(&self, name: &str) -> bool {
        self.pkey.iter().any(|key| key == name)
    }

    /// The primary-key columns' definitions, in declaration order.
    pub fn pkey_columns(&self) -> impl Iterator<Item = &DbColumn> {
        self.pkey.iter().filter_map(|key| self.column(key.as_str()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Plain names keep today's form, a dot or quote in either part
    /// quotes both, no two sources share a name, and each name reads
    /// back as its source.
    #[test]
    fn a_table_name_is_unique_per_source_and_reads_back() {
        let cases = [
            ("public", "tickets", "tickets"),
            ("billing", "invoices", "billing.invoices"),
            ("public", "a.b", "\"public\".\"a.b\""),
            ("a", "b", "a.b"),
            ("a.b", "x", "\"a.b\".\"x\""),
            ("public", "say\"hi", "\"public\".\"say\"\"hi\""),
            ("we\"ird", "t.x", "\"we\"\"ird\".\"t.x\""),
            ("Billing", "Invoices", "Billing.Invoices"),
        ];
        let mut seen = std::collections::HashSet::new();
        for (schema, table, name) in cases {
            let made = TableName::of(schema, table);
            assert_eq!(made.as_str(), name);
            assert!(seen.insert(made.clone()), "{name} made twice");
            let (back_schema, back_table) = made.source();
            assert_eq!((&*back_schema, &*back_table), (schema, table), "{name}");
        }
        assert_eq!(
            TableName::from("\"open").source(),
            ("public".into(), "\"open".into())
        );
    }

    /// The catalog finds a table by its schema and table apart, dots
    /// included, and does not confuse `public."a.b"` with `a.b`.
    #[test]
    fn the_catalog_finds_a_table_by_its_source() {
        let table =
            |name: TableName| DbTable::new(name, ["id"], vec![DbColumn::new("id", ValueType::Int)]);
        let catalog = Catalog::new([
            table(TableName::of("public", "a.b")),
            table(TableName::of("a", "b")),
        ]);
        assert_eq!(
            catalog
                .table_by_source("public", "a.b")
                .unwrap()
                .name
                .as_str(),
            "\"public\".\"a.b\""
        );
        assert_eq!(
            catalog.table_by_source("a", "b").unwrap().name.as_str(),
            "a.b"
        );
        assert!(catalog.table_by_source("public", "b").is_none());
    }

    /// A table's log line names its key and lists every column with its
    /// type, the key first and the rest by name.
    #[test]
    fn a_table_displays_its_key_and_typed_columns_in_layout_order() {
        let table = DbTable::new(
            "tickets",
            ["id"],
            vec![
                DbColumn::new("title", ValueType::String),
                DbColumn::new("id", ValueType::Int),
                DbColumn::new("owner", ValueType::String),
            ],
        );
        assert_eq!(
            table.to_string(),
            "`tickets` key (id), 3 columns: id Int owner String title String"
        );
    }

    /// [`DbTable::new`] stamps the table name onto every column and resolves
    /// columns and pkey membership by name.
    #[test]
    fn new_stamps_table_onto_columns_and_resolves_by_name() {
        let table = DbTable::new(
            "tickets",
            ["id"],
            vec![
                DbColumn::new("id", ValueType::Int),
                DbColumn::new("status", ValueType::String),
            ],
        );
        let status = table.column("status").expect("declared");
        assert_eq!(status.table, "tickets");
        assert_eq!(status.r#type, ValueType::String);
        assert!(table.is_pkey("id"));
        assert!(!table.is_pkey("status"));
        assert!(table.column("ghost").is_none());
    }

    /// Declaring the same column name twice panics in [`DbTable::new`].
    #[test]
    #[should_panic(expected = "declared twice")]
    fn duplicate_column_names_are_rejected() {
        DbTable::new(
            "t",
            ["a"],
            vec![
                DbColumn::new("a", ValueType::Int),
                DbColumn::new("a", ValueType::String),
            ],
        );
    }

    /// A pkey entry naming an undeclared column panics in [`DbTable::new`].
    #[test]
    #[should_panic(expected = "not in the column list")]
    fn pkey_must_reference_a_declared_column() {
        DbTable::new("t", ["ghost"], vec![DbColumn::new("a", ValueType::Int)]);
    }

    /// A row image from `(column, value)` pairs.
    fn row(pairs: &[(&str, Value)]) -> RowData {
        RowData::from(
            pairs
                .iter()
                .map(|(column, value)| (ColumnName::from(*column), value.clone()))
                .collect::<HashMap<ColumnName, Value>>(),
        )
    }

    /// A composite name is one name for its parts, never equal to a
    /// column, and prints as the parts in parentheses; one part alone is
    /// the column itself.
    #[test]
    fn a_composite_name_stands_for_its_parts() {
        let key = ColumnName::composite(["org_id", "ticket_id"]);
        assert!(key.is_composite());
        assert_eq!(key.parts().collect::<Vec<_>>(), ["org_id", "ticket_id"]);
        assert_eq!(key.to_string(), "(org_id,ticket_id)");
        assert_ne!(key, ColumnName::from("org_id"));
        assert_eq!(
            ColumnName::from(key.as_str()),
            key,
            "survives a &str round trip"
        );
        let lone = ColumnName::composite(["org_id"]);
        assert!(!lone.is_composite());
        assert_eq!(lone, ColumnName::from("org_id"));
        assert_eq!(lone.to_string(), "org_id");
    }

    /// A composite's value is the components as one list, each folded to
    /// its equality key; a plain column's value is the column's, borrowed,
    /// `NULL` included.
    #[test]
    fn a_composite_value_is_the_folded_components() {
        let key = ColumnName::composite(["org_id", "ticket_id"]);
        let image = row(&[
            ("org_id", Value::Float(7.0)),
            ("ticket_id", Value::Int(42)),
            ("title", Value::Null),
        ]);
        assert_eq!(
            key.of(&image).as_deref(),
            Some(&Value::List(vec![Value::Int(7), Value::Int(42)]))
        );
        assert_eq!(
            ColumnName::from("org_id").of(&image).as_deref(),
            Some(&Value::Float(7.0)),
            "a plain column is not folded: the engine folds where it compares"
        );
        assert_eq!(
            ColumnName::from("title").of(&image).as_deref(),
            Some(&Value::Null)
        );
        assert_eq!(ColumnName::from("ghost").of(&image), None);
    }

    /// A composite with a `NULL` or a missing component has no value at
    /// all: such a key joins nothing.
    #[test]
    fn a_composite_with_a_null_or_missing_component_has_no_value() {
        let key = ColumnName::composite(["org_id", "ticket_id"]);
        let null_part = row(&[("org_id", Value::Int(7)), ("ticket_id", Value::Null)]);
        assert_eq!(key.of(&null_part), None);
        let missing_part = row(&[("org_id", Value::Int(7))]);
        assert_eq!(key.of(&missing_part), None);
    }
}
