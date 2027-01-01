//! Schema changes as the schema-change event trigger's messages report
//! them. Its end trigger (`<app>_ddl_end_<shard>`, on `ddl_command_end`)
//! writes a logical message into the WAL inside the migration's own
//! transaction, with prefix `<app>/<shard>/ddl`, whenever the published
//! schema changed; the feed receives it at the position of the change,
//! ahead of any row of the same transaction. The payload is the whole published
//! schema before and after the command (`previousSchema`, `schema`): every
//! table with its columns (name, type name, type class, default text) and
//! its key. This module parses it, tells what happened from the two
//! schemas against the catalog the server holds, and turns what the
//! server absorbs into [`SchemaChange`]s: a table added, a column added
//! with no default or a constant one, together with the catalog those
//! changes make. Anything else a migration did to a table's shape is a
//! reason to stop, and the server stops.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use tokio_postgres::Client;

use super::publication::{PublicationShape, When};
use super::text;
use crate::ivm::SchemaChange;
use crate::model::{Catalog, DbColumn, DbTable, TableName, Value, ValueType};
use crate::sync::catalog::{with_column, with_table};
use crate::sync::storage::StorageError;

/// Where the feed hears of schema changes: the prefix of the trigger's
/// messages, and the schemas whose tables the catalog serves (a table
/// added elsewhere is not carried).
#[derive(Debug, Clone)]
pub struct DdlSource {
    pub prefix: String,
    pub schemas: Vec<String>,
}

/// What one message meant: the changes to absorb, in the order they
/// apply, and the catalog they make. A column added carries its table's
/// row layout up to that column. The last one's is the layout of that
/// catalog's table, the one every row decoded from then on shares, so a
/// row on it is known complete at a glance.
#[derive(Debug)]
pub struct Classified {
    pub changes: Vec<SchemaChange>,
    pub catalog: Catalog,
}

/// One message of the trigger, as much of it as the server reads.
#[derive(Debug, Deserialize)]
pub struct DdlMessage {
    #[serde(rename = "type")]
    pub kind: String,
    pub event: Option<DdlEvent>,
    pub schema: Option<PublishedSchema>,
    #[serde(rename = "previousSchema")]
    pub previous: Option<PublishedSchema>,
}

/// The command that fired the trigger.
#[derive(Debug, Deserialize)]
pub struct DdlEvent {
    pub tag: String,
}

/// The published schema at one moment: its tables (indexes are not read)
/// and what each of the server's publications sends.
#[derive(Debug, Deserialize)]
pub struct PublishedSchema {
    pub tables: Vec<PublishedTable>,
    #[serde(default)]
    pub publications: HashMap<String, PublicationFlags>,
}

/// What a publication sends: its change types and whether a partitioned
/// table's changes come under its root's name, which the publication
/// rules ([`PublicationShape::check`]) look at.
#[derive(Debug, Deserialize)]
pub struct PublicationFlags {
    pub insert: bool,
    pub update: bool,
    pub delete: bool,
    pub truncate: bool,
    #[serde(rename = "viaRoot")]
    pub via_root: bool,
}

impl PublicationFlags {
    /// The shape the publication rules look at: these flags of
    /// publication `name`, the served tables it streams with a row
    /// filter, and those whose columns it leaves out.
    fn shape(
        &self,
        name: &str,
        filtered: Vec<(TableName, String)>,
        left_out: Vec<(TableName, Vec<String>)>,
    ) -> PublicationShape {
        PublicationShape {
            name: name.to_owned(),
            insert: self.insert,
            update: self.update,
            delete: self.delete,
            truncate: self.truncate,
            via_root: self.via_root,
            filtered,
            left_out,
        }
    }
}

/// One published table: its schema and name, its columns by name, its
/// primary key in order, and how each of the server's publications
/// publishes it.
#[derive(Debug, Deserialize)]
pub struct PublishedTable {
    pub schema: String,
    pub name: String,
    pub columns: HashMap<String, PublishedColumn>,
    #[serde(rename = "primaryKey", default)]
    pub primary_key: Vec<String>,
    #[serde(default)]
    pub publications: HashMap<String, TablePublication>,
}

/// How one publication publishes a table: its row filter, if any, and
/// the table's columns its column list leaves out (generated ones aside),
/// in table order.
#[derive(Debug, Deserialize)]
pub struct TablePublication {
    #[serde(rename = "rowFilter")]
    pub row_filter: Option<String>,
    #[serde(rename = "leftOut", default)]
    pub left_out: Vec<String>,
}

/// One published column: its type as `pg_type` names it (an array as
/// `text[]`), the type's class (`e` for an enum), and its default
/// expression's text when it has one.
#[derive(Debug, Deserialize)]
pub struct PublishedColumn {
    #[serde(rename = "dataType", default)]
    pub data_type: String,
    #[serde(rename = "typeOID", default)]
    pub type_oid: Option<i64>,
    #[serde(rename = "pgTypeClass")]
    pub pg_type_class: Option<String>,
    #[serde(rename = "baseTypeOID", default)]
    pub base_type_oid: Option<i64>,
    #[serde(rename = "basePgTypeClass", default)]
    pub base_pg_type_class: Option<String>,
    #[serde(rename = "baseSendsText", default)]
    pub base_sends_text: Option<bool>,
    #[serde(rename = "baseElemSendsText", default)]
    pub base_elem_sends_text: Option<bool>,
    #[serde(rename = "baseType", default)]
    pub base_type: Option<String>,
    #[serde(rename = "elementOID", default)]
    pub element_oid: Option<i64>,
    #[serde(rename = "baseElemTypeClass", default)]
    pub base_elem_type_class: Option<String>,
    #[serde(rename = "isArray", default)]
    pub is_array: bool,
    pub dflt: Option<String>,
}

impl PublishedColumn {
    /// Adapt the trigger's final-base metadata to the shared mapper. Older
    /// payloads have no base fields and retain their old fallback behavior.
    fn pg_type(&self) -> super::catalog::PgType<'_> {
        let oid = |value: i64| u32::try_from(value).unwrap_or(0);
        let declared_oid = self.type_oid.map_or(0, oid);
        let base_name = self.base_type.as_deref().unwrap_or_else(|| {
            self.data_type.trim_end_matches("[]")
        });
        let is_array = self.is_array || self.data_type.ends_with("[]");
        super::catalog::PgType {
            base_name,
            base_class: self
                .base_pg_type_class
                .as_deref()
                .or(self.pg_type_class.as_deref())
                .unwrap_or(""),
            base_sends_text: self.base_sends_text.unwrap_or(false),
            base_oid: self.base_type_oid.map_or(declared_oid, oid),
            // An array's element name comes from the base type's `typname`
            // (`_int8` → `int8`), which the trigger supplies. Falling back
            // to stripping `[]` from the declared name breaks a domain over
            // an array: `data_type` is then the domain's own name, with no
            // `[]` to strip, so a domain over `text[]` would lose its
            // element and classify as `List(Raw)`.
            element_name: if is_array {
                self.base_type
                    .as_deref()
                    .map(|base| base.strip_prefix('_').unwrap_or(base))
                    .unwrap_or_else(|| self.data_type.trim_end_matches("[]"))
            } else {
                ""
            },
            element_class: self.base_elem_type_class.as_deref().unwrap_or(""),
            element_sends_text: self.base_elem_sends_text.unwrap_or(false),
            element_oid: self.element_oid.map_or_else(
                || super::binary::array_element(declared_oid).unwrap_or(0),
                oid,
            ),
            is_array,
            is_domain: self.base_type_oid.is_some() && self.pg_type_class.as_deref() == Some("d"),
        }
    }

    /// Both ingestion paths construct a complete column from the shared mapper.
    pub fn to_db_column(&self, name: &str) -> DbColumn {
        self.pg_type().to_db_column(name)
    }
}

impl DdlMessage {
    /// The message parsed from its text.
    pub fn parse(text: &str) -> Result<DdlMessage, String> {
        serde_json::from_str(text).map_err(|error| format!("unreadable DDL message: {error}"))
    }

    /// Whether the message carries a schema after a change (`ddlUpdate`,
    /// or the `schemaSnapshot` a comment on the publication produces);
    /// `ddlStart` does not.
    pub fn is_update(&self) -> bool {
        matches!(self.kind.as_str(), "ddlUpdate" | "schemaSnapshot") && self.schema.is_some()
    }

    /// The command tag, for the log.
    pub fn tag(&self) -> &str {
        self.event.as_ref().map_or("?", |event| event.tag.as_str())
    }
}

impl PublishedTable {
    /// The catalog name of the table.
    pub fn catalog_name(&self) -> TableName {
        TableName::of(&self.schema, &self.name)
    }

    /// The table as the catalog would carry it: its carriable columns and
    /// its key; `None` when it has no key or a key column is not carriable,
    /// with the reason.
    pub fn to_db_table(&self) -> Result<DbTable, String> {
        if self.primary_key.is_empty() {
            return Err(format!("{}: no primary key", self.catalog_name()));
        }
        let mut columns = Vec::with_capacity(self.columns.len());
        for (name, column) in &self.columns {
            // Build the column once; its type is then the one both the key
            // check and the catalog use.
            let column = column.to_db_column(name);
            if self.primary_key.iter().any(|key| key == name)
                && !super::catalog::keyable(&column.r#type)
            {
                return Err(format!(
                    "{}: key column `{name}` has a type the engine cannot key by, {}",
                    self.catalog_name(),
                    self.columns[name].data_type
                ));
            }
            columns.push(column);
        }
        Ok(DbTable::new(
            self.catalog_name(),
            self.primary_key.iter().map(String::as_str),
            columns,
        ))
    }
}

/// The value every existing row holds for a column added with default
/// `text`, when it can be known from the text alone: no default is
/// `NULL`; a constant (a quoted literal with or without a cast, a number,
/// `true`, `false`, `NULL`) is that value in the column's type. `None`
/// for an expression (`now()`, `gen_random_uuid()`, `nextval(…)`, and
/// anything else the parser does not recognise), whose value only the
/// database's rows hold.
pub fn parse_default(text: Option<&str>, declared: &ValueType) -> Option<Value> {
    let Some(text) = text else {
        return Some(Value::Null);
    };
    let literal = strip_cast(text.trim());
    if literal.eq_ignore_ascii_case("null") {
        return Some(Value::Null);
    }
    if let Some(quoted) = quoted_literal(literal) {
        return typed(&quoted, declared);
    }
    match literal {
        "true" | "false" => match declared {
            ValueType::Bool => Some(Value::Bool(literal == "true")),
            ValueType::String => Some(Value::String(literal.to_owned())),
            _ => None,
        },
        _ if literal
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'-' || byte == b'.')
            && literal.bytes().any(|byte| byte.is_ascii_digit()) =>
        {
            typed(literal, declared)
        }
        _ => None,
    }
}

/// `text` without the trailing cast PostgreSQL writes on a default
/// (`'x'::text`, `'{}'::jsonb`, `0::bigint`, `'a'::character varying`),
/// and without one pair of parentheses around it.
fn strip_cast(text: &str) -> &str {
    let mut text = text;
    loop {
        let trimmed = text.trim();
        let unwrapped = trimmed
            .strip_prefix('(')
            .and_then(|inner| inner.strip_suffix(')'))
            .filter(|inner| !inner.contains(['(', ')']))
            .unwrap_or(trimmed);
        let uncast = match quoted_end(unwrapped) {
            Some(end) => match unwrapped[end..].strip_prefix("::") {
                Some(rest) if is_type_name(rest) => &unwrapped[..end],
                _ => unwrapped,
            },
            None => match unwrapped.find("::") {
                Some(at)
                    if is_type_name(&unwrapped[at + 2..])
                        && !unwrapped[..at].contains(['(', ' ']) =>
                {
                    &unwrapped[..at]
                }
                _ => unwrapped,
            },
        };
        if uncast == text {
            return text;
        }
        text = uncast;
    }
}

/// Whether `text` is nothing but a type name as a cast writes it:
/// `text`, `character varying(20)`, `timestamp with time zone`, `text[]`.
fn is_type_name(text: &str) -> bool {
    let text = text.trim();
    !text.is_empty()
        && text
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'"')
        && text.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'_' | b' ' | b'(' | b')' | b',' | b'[' | b']' | b'"' | b'.'
                )
        })
}

/// Where the quoted literal `text` starts with ends (the index after its
/// closing quote), honouring doubled quotes.
fn quoted_end(text: &str) -> Option<usize> {
    let mut bytes = text.bytes().enumerate();
    bytes.next().filter(|(_, byte)| *byte == b'\'')?;
    while let Some((index, byte)) = bytes.next() {
        if byte == b'\'' {
            match text.as_bytes().get(index + 1) {
                Some(b'\'') => {
                    bytes.next();
                }
                _ => return Some(index + 1),
            }
        }
    }
    None
}

/// The content of a whole quoted literal, doubled quotes undoubled.
fn quoted_literal(text: &str) -> Option<String> {
    let end = quoted_end(text)?;
    (end == text.len()).then(|| text[1..end - 1].replace("''", "'"))
}

/// A literal's text as a value of `declared`, or `None` when it does not
/// read as one.
fn typed(text: &str, declared: &ValueType) -> Option<Value> {
    Some(match declared {
        ValueType::String => Value::String(text.to_owned()),
        ValueType::Json => Value::json(crate::model::JsonText::standard_only(text::json_as_jsonb(text))),
        ValueType::Int => Value::Int(text.parse().ok()?),
        ValueType::Float => Value::Float(text.parse().ok()?),
        ValueType::Numeric => Value::Numeric(text::numeric_digits(text)?),
        ValueType::Bool => Value::Bool(match text {
            "t" | "true" | "1" => true,
            "f" | "false" | "0" => false,
            _ => return None,
        }),
        ValueType::Timestamp => Value::Timestamp(text::timestamp(text)?),
        ValueType::Day => Value::Day(text::day(text)?),
        ValueType::Time => Value::Time(text::time_of_day(text)?),
        ValueType::Bytes => Value::Bytes(text::hex_bytes(text)?),
        ValueType::List(inner) => match text::array_literal(text, inner) {
            Value::List(items) => Value::List(items),
            _ => return None,
        },
        ValueType::Date
        | ValueType::Datetime
        | ValueType::Raw
        | ValueType::Map(_, _) => return None,
    })
}

/// What a message means against `catalog`, for the tables of `schemas`:
/// the changes to absorb with the catalog they make, or the reason the
/// server must stop. A message that changes nothing the catalog carries
/// classifies as no change and the catalog as it was. Columns added
/// together come one change each, in order, each on the layout holding it
/// and the ones before it, so that a row is never laid out with a column
/// whose value has yet to come; the last one's layout is the catalog's.
pub fn classify(
    catalog: &Catalog,
    schemas: &[String],
    message: &DdlMessage,
) -> Result<Classified, String> {
    let Some(after) = &message.schema else {
        return Ok(Classified {
            changes: Vec::new(),
            catalog: catalog.clone(),
        });
    };
    let served = |table: &PublishedTable| schemas.contains(&table.schema);
    let mut publications: Vec<_> = after.publications.iter().collect();
    publications.sort_by(|a, b| a.0.cmp(b.0));
    let mut tables: Vec<&PublishedTable> = after.tables.iter().filter(|table| served(table)).collect();
    tables.sort_by(|a, b| (&a.schema, &a.name).cmp(&(&b.schema, &b.name)));
    for (name, flags) in publications {
        let published = || {
            tables
                .iter()
                .filter_map(|table| Some((table.catalog_name(), table.publications.get(name)?)))
        };
        let filtered = published()
            .filter_map(|(table, publication)| Some((table, publication.row_filter.clone()?)))
            .collect();
        let left_out = published()
            .filter(|(_, publication)| !publication.left_out.is_empty())
            .map(|(table, publication)| (table, publication.left_out.clone()))
            .collect();
        flags.shape(name, filtered, left_out).check(When::Live)?;
    }
    let before: HashMap<TableName, &PublishedTable> = message
        .previous
        .iter()
        .flat_map(|schema| schema.tables.iter())
        .filter(|table| served(table))
        .map(|table| (table.catalog_name(), table))
        .collect();
    let mut changes = Vec::new();
    let mut catalog_now = catalog.clone();
    let mut present: HashSet<TableName> = HashSet::new();
    for table in after.tables.iter().filter(|table| served(table)) {
        let name = table.catalog_name();
        present.insert(name.clone());
        match catalog.table(name.as_str()) {
            None => {
                if before.contains_key(&name) {
                    continue;
                }
                match table.to_db_table() {
                    Ok(added) => {
                        catalog_now = with_table(&catalog_now, added.clone());
                        changes.push(SchemaChange::TableAdded { table: added });
                    }
                    Err(reason) => crate::log::log_warn!("new table not carried: {reason}"),
                }
            }
            Some(held) => {
                for mut change in column_changes(held, table)? {
                    if let SchemaChange::ColumnAdded { column, schema, .. } = &mut change
                        && let Some(current) = catalog_now.table(name.as_str())
                    {
                        let widened = with_column(current, column.clone());
                        *schema = widened.row_schema().clone();
                        catalog_now = with_table(&catalog_now, widened);
                    }
                    changes.push(change);
                }
            }
        }
    }
    for (name, _) in before {
        if !present.contains(&name) && catalog.table(name.as_str()).is_some() {
            return Err(format!("table `{name}` was removed or renamed"));
        }
    }
    Ok(Classified {
        changes,
        catalog: catalog_now,
    })
}

/// The columns `published` has that `held` lacks, as additions; an error
/// for a column `held` has that `published` lacks or carries as another
/// kind, for a key that changed, and for an addition whose default is an
/// expression.
fn column_changes(held: &DbTable, published: &PublishedTable) -> Result<Vec<SchemaChange>, String> {
    let name = held.name.clone();
    let key: Vec<&str> = published.primary_key.iter().map(String::as_str).collect();
    let held_key: Vec<&str> = held.pkey.iter().map(|column| column.as_str()).collect();
    if key != held_key {
        return Err(format!(
            "the primary key of `{name}` changed from ({}) to ({})",
            held_key.join(", "),
            key.join(", ")
        ));
    }
    for (column_name, column) in &held.columns {
        match published.columns.get(column_name.as_str()) {
            None => {
                return Err(format!(
                    "column `{column_name}` of `{name}` was removed or renamed"
                ));
            }
            Some(after) => {
                let now = after.to_db_column(column_name.as_str()).r#type;
                if now != column.r#type {
                    return Err(format!(
                        "column `{column_name}` of `{name}` changed type to {} ({:?} from {:?})",
                        after.data_type, now, column.r#type
                    ));
                }
            }
        }
    }
    let mut added: Vec<(&String, &PublishedColumn)> = published
        .columns
        .iter()
        .filter(|(column_name, _)| held.column(column_name.as_str()).is_none())
        .collect();
    added.sort_by(|a, b| a.0.cmp(b.0));
    let mut changes = Vec::new();
    for (column_name, column) in added {
        let mapped = column.to_db_column(column_name);
        let Some(value) = parse_default(column.dflt.as_deref(), &mapped.r#type) else {
            return Err(format!(
                "column `{column_name}` of `{name}` was added with an expression default ({})",
                column.dflt.as_deref().unwrap_or("")
            ));
        };
        changes.push(SchemaChange::ColumnAdded {
            table: TableName::from(name.as_str()),
            column: mapped,
            value,
            schema: held.row_schema().clone(),
        });
    }
    Ok(changes)
}

/// Whether the event trigger `name` exists on `ddl_command_end` and is
/// enabled; what the server insists on before it serves.
pub async fn trigger_present(client: &Client, name: &str) -> Result<bool, StorageError> {
    let row = client
        .query_opt(
            "SELECT evtenabled::text FROM pg_event_trigger WHERE evtname = $1 AND evtevent = 'ddl_command_end'",
            &[&name],
        )
        .await?;
    Ok(row.is_some_and(|row| row.get::<_, String>(0) != "D"))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::model::{DbColumn, DbTable, ValueType};

    /// A `ddlUpdate` as the trigger writes it, cut down to the fields read.
    fn message(previous: &str, after: &str) -> DdlMessage {
        DdlMessage::parse(&format!(
            r#"{{"type": "ddlUpdate", "version": 1, "event": {{"tag": "ALTER TABLE"}},
                 "context": {{"query": "alter table"}},
                 "previousSchema": {{"tables": [{previous}], "indexes": []}},
                 "schema": {{"tables": [{after}], "indexes": []}}}}"#
        ))
        .expect("a message")
    }

    /// One table of the payload.
    fn published(name: &str, columns: &[(&str, &str, Option<&str>)], key: &[&str]) -> String {
        let columns: Vec<String> = columns
            .iter()
            .map(|(column, data_type, dflt)| {
                format!(
                    r#""{column}": {{"pos": 1, "dataType": "{data_type}", "pgTypeClass": "b", "typeOID": 1, "notNull": false, "dflt": {}}}"#,
                    dflt.map_or("null".to_owned(), |text| format!("\"{}\"", text.replace('"', "\\\"")))
                )
            })
            .collect();
        let key: Vec<String> = key.iter().map(|k| format!("\"{k}\"")).collect();
        format!(
            r#"{{"oid": 1, "schema": "public", "name": "{name}", "columns": {{{}}}, "primaryKey": [{}], "publications": {{}}}}"#,
            columns.join(", "),
            key.join(", ")
        )
    }

    /// The catalog before the migration: tickets(id, status).
    fn catalog() -> Catalog {
        Catalog::new(vec![DbTable::new(
            "tickets",
            ["id"],
            vec![
                DbColumn::new("id", ValueType::Int),
                DbColumn::new("status", ValueType::String),
            ],
        )])
    }

    /// A migration on a source whose `lc_monetary` is not the usual two
    /// digits: absorbing a column must keep that scale, and must keep the
    /// held columns' source metadata (the OIDs used for binary decoding
    /// and the domain flag used for source type information).
    #[test]
    fn a_migration_keeps_the_sources_money_scale_and_the_columns_metadata() {
        let before = Catalog::new(vec![DbTable::new(
            "tickets",
            ["id"],
            vec![
                DbColumn::new("id", ValueType::Int)
                    .with_type_oid(20)
                    .with_is_domain(true),
                DbColumn::new("amount", ValueType::Raw).with_type_oid(790),
            ],
        )])
        .with_money_scale(0);
        let wider = published(
            "tickets",
            &[
                ("id", "int8", None),
                ("amount", "money", None),
                ("owner", "text", Some("'nobody'::text")),
            ],
            &["id"],
        );
        let classified = classify(
            &before,
            &["public".into()],
            &message(&published("tickets", TICKETS, &["id"]), &wider),
        )
        .unwrap();
        assert_eq!(classified.catalog.money_scale(), 0, "a migration does not reset the scale");
        let held = classified.catalog.table("tickets").unwrap();
        assert_eq!(held.column("id").unwrap().type_oid, 20);
        assert!(held.column("id").unwrap().is_domain, "keep source type information");
        assert_eq!(held.column("amount").unwrap().type_oid, 790);
        assert_eq!(held.column("owner").unwrap().type_oid, 1);
    }

    /// Several columns added by one migration: each change is on the layout
    /// of the columns up to it, so the first says nothing of the second,
    /// and the last is on the very layout the new catalog carries.
    #[test]
    fn columns_added_together_widen_the_layout_one_at_a_time() {
        let wider = published(
            "tickets",
            &[
                ("id", "int8", None),
                ("status", "text", None),
                ("owner", "text", Some("'nobody'::text")),
                ("source", "text", Some("'web'::text")),
            ],
            &["id"],
        );
        let classified = classify(
            &catalog(),
            &["public".into()],
            &message(&published("tickets", TICKETS, &["id"]), &wider),
        )
        .unwrap();
        let layouts: Vec<_> = classified
            .changes
            .iter()
            .map(|change| match change {
                SchemaChange::ColumnAdded { column, schema, .. } => (column.name.clone(), schema),
                other => panic!("unexpected change {other:?}"),
            })
            .collect();
        assert_eq!(layouts.len(), 2);
        let (first, on) = &layouts[0];
        assert!(on.names().contains(first));
        assert!(
            !on.names().contains(&layouts[1].0),
            "the second column's value has yet to come: {on:?}"
        );
        assert!(Arc::ptr_eq(
            layouts[1].1,
            classified.catalog.table("tickets").unwrap().row_schema()
        ));
    }

    /// Declared domains use the same mapper as startup: nested declarations
    /// resolve to the final base, never to a user-defined `Raw` type.
    #[test]
    fn schema_change_types_resolve_nested_domains_to_the_final_base() {
        let column: PublishedColumn = serde_json::from_str(r#"{
            "dataType": "account_id", "pgTypeClass": "d", "typeOID": 50001,
            "baseTypeOID": 20, "baseType": "int8", "basePgTypeClass": "b",
            "isArray": false, "elementOID": 0, "baseElemTypeClass": "",
            "dflt": null
        }"#)
        .unwrap();
        assert_eq!(column.to_db_column("c").r#type, ValueType::Int);
        let column = column.to_db_column("id");
        assert_eq!(column.type_oid, 20);
        assert_eq!(column.element_oid, 0);
        assert!(column.is_domain);
    }

    /// A domain over an array has no `[]` in its declared name, so its
    /// element comes from the base `typname`; it must classify the same way
    /// startup does rather than falling back to a raw element.
    #[test]
    fn a_domain_over_an_array_keeps_its_element_type() {
        let column: PublishedColumn = serde_json::from_str(r#"{
            "dataType": "tags", "pgTypeClass": "d", "typeOID": 50010,
            "baseTypeOID": 1009, "baseType": "_text", "basePgTypeClass": "b",
            "isArray": true, "elementOID": 25, "baseElemTypeClass": "b",
            "dflt": null
        }"#)
        .unwrap();
        assert_eq!(
            column.to_db_column("c").r#type,
            ValueType::List(Box::new(ValueType::String)),
            "a domain over text[] stays a list of strings"
        );
        assert!(column.to_db_column("c").is_domain);
    }

    const TICKETS: &[(&str, &str, Option<&str>)] =
        &[("id", "int8", None), ("status", "text", None)];

    /// The defaults PostgreSQL writes: a constant is read in the column's
    /// type, no default is `NULL`, an expression is unknown.
    #[test]
    fn defaults_are_read_when_constant() {
        let text = |t: &str| parse_default(Some(t), &ValueType::String);
        assert_eq!(text("'PENDING'::text"), Some(Value::from("PENDING")));
        assert_eq!(
            text("'it''s'::character varying"),
            Some(Value::from("it's"))
        );
        assert_eq!(text("'x'"), Some(Value::from("x")));
        assert_eq!(parse_default(None, &ValueType::String), Some(Value::Null));
        assert_eq!(
            parse_default(Some("NULL::text"), &ValueType::Int),
            Some(Value::Null)
        );
        assert_eq!(
            parse_default(Some("false"), &ValueType::Bool),
            Some(Value::Bool(false))
        );
        assert_eq!(
            parse_default(Some("0"), &ValueType::Int),
            Some(Value::Int(0))
        );
        assert_eq!(
            parse_default(Some("'42'::bigint"), &ValueType::Int),
            Some(Value::Int(42))
        );
        assert_eq!(
            parse_default(Some("(-1)"), &ValueType::Int),
            Some(Value::Int(-1))
        );
        assert_eq!(
            parse_default(Some("1.5"), &ValueType::Float),
            Some(Value::Float(1.5))
        );
        assert_eq!(
            parse_default(Some("'{\"b\": 1, \"a\": [1.50]}'::jsonb"), &ValueType::Json),
            Some(Value::json(crate::model::JsonText::standard_only(
                "{\"a\": [1.5], \"b\": 1}".to_owned()
            ))),
            "a JSON default in the standard form"
        );
        assert_eq!(
            parse_default(
                Some("'{a,b}'::text[]"),
                &ValueType::List(Box::new(ValueType::String))
            ),
            Some(Value::List(vec![Value::from("a"), Value::from("b")]))
        );
        assert_eq!(
            parse_default(
                Some("'2026-01-02 03:04:05+00'::timestamp with time zone"),
                &ValueType::Timestamp
            ),
            Some(Value::Timestamp(text::timestamp("2026-01-02 03:04:05+00").unwrap()))
        );
        for expression in [
            "now()",
            "CURRENT_TIMESTAMP",
            "(gen_random_uuid())::text",
            "nextval('t_id_seq'::regclass)",
            "(1 + 2)",
            "'x'::text || 'y'",
        ] {
            assert_eq!(
                parse_default(Some(expression), &ValueType::String),
                None,
                "{expression}"
            );
        }
        assert_eq!(
            parse_default(Some("'abc'"), &ValueType::Int),
            None,
            "not a number"
        );
    }

    /// Published types map as the startup catalog maps them.
    #[test]
    fn published_types_map_like_the_catalog() {
        let column = |data_type: &str, class: &str| PublishedColumn {
            data_type: data_type.to_owned(),
            type_oid: None,
            pg_type_class: Some(class.to_owned()),
            base_type_oid: None,
            base_pg_type_class: None,
            base_sends_text: None,
            base_elem_sends_text: None,
            base_type: None,
            element_oid: None,
            base_elem_type_class: None,
            is_array: false,
            dflt: None,
        };
        assert_eq!(column("int8", "b").to_db_column("c").r#type, ValueType::Int);
        assert_eq!(
            column("timestamptz", "b").to_db_column("c").r#type,
            ValueType::Timestamp
        );
        assert_eq!(column("jsonb", "b").to_db_column("c").r#type, ValueType::Json);
        assert_eq!(
            column("TicketStatus", "e").to_db_column("c").r#type,
            ValueType::String
        );
        assert_eq!(
            column("text[]", "b").to_db_column("c").r#type,
            ValueType::List(Box::new(ValueType::String))
        );
        assert_eq!(column("bytea", "b").to_db_column("c").r#type, ValueType::Bytes);
        assert_eq!(column("numeric", "b").to_db_column("c").r#type, ValueType::Numeric);
        assert_eq!(column("money", "b").to_db_column("c").r#type, ValueType::Raw);
    }

    /// A `ddlUpdate` whose schema after the change carries `publications`
    /// (the trigger's flags object) beside `after`'s tables.
    fn message_with_publications(previous: &str, after: &str, publications: &str) -> DdlMessage {
        DdlMessage::parse(&format!(
            r#"{{"type": "ddlUpdate", "version": 1, "event": {{"tag": "ALTER PUBLICATION"}},
                 "previousSchema": {{"tables": [{previous}], "indexes": []}},
                 "schema": {{"tables": [{after}], "indexes": [], "publications": {publications}}}}}"#
        ))
        .expect("a message")
    }

    /// The trigger's flags object for publication `pub` with every flag on
    /// but `off`.
    fn flags_without(off: &str) -> String {
        let flag = |name: &str| name != off;
        format!(
            r#"{{"pub": {{"insert": {}, "update": {}, "delete": {}, "truncate": {}, "viaRoot": {}}}}}"#,
            flag("insert"),
            flag("update"),
            flag("delete"),
            flag("truncate"),
            flag("viaRoot")
        )
    }

    /// A publication that stops sending a change type, or stops sending
    /// partitioned tables through their root, stops the feed with the
    /// command that restores it; one that sends everything changes nothing.
    #[test]
    fn a_publication_that_stops_sending_a_change_stops_the_feed() {
        let tickets = published("tickets", TICKETS, &["id"]);
        for off in ["insert", "update", "delete", "truncate"] {
            let error = classify(
                &catalog(),
                &["public".into()],
                &message_with_publications(&tickets, &tickets, &flags_without(off)),
            )
            .expect_err(off);
            assert!(error.contains(&format!("no longer publishes {off}")), "{error}");
            assert!(
                error.contains(
                    "ALTER PUBLICATION \"pub\" SET (publish = 'insert, update, delete, truncate')"
                ),
                "{error}"
            );
        }
        let error = classify(
            &catalog(),
            &["public".into()],
            &message_with_publications(&tickets, &tickets, &flags_without("viaRoot")),
        )
        .expect_err("via root");
        assert!(
            error.contains("SET (publish_via_partition_root = true)"),
            "{error}"
        );
        let intact = classify(
            &catalog(),
            &["public".into()],
            &message_with_publications(&tickets, &tickets, &flags_without("")),
        )
        .expect("every flag on");
        assert!(intact.changes.is_empty());
    }

    /// A row filter on a served table stops the feed; one on a table of a
    /// schema the server does not serve changes nothing.
    #[test]
    fn a_row_filter_on_a_served_table_stops_the_feed() {
        let tickets = published("tickets", TICKETS, &["id"]);
        let filtered = tickets.replace(
            r#""publications": {}"#,
            r#""publications": {"pub": {"rowFilter": "(id > 0)"}}"#,
        );
        assert_ne!(tickets, filtered, "the payload carries the filter");
        let error = classify(
            &catalog(),
            &["public".into()],
            &message_with_publications(&tickets, &filtered, &flags_without("")),
        )
        .expect_err("a filtered served table");
        assert!(error.contains("`tickets`"), "{error}");
        assert!(
            error.contains("now has a row filter on `tickets` (id > 0)"),
            "{error}"
        );

        let elsewhere = filtered.replace(r#""schema": "public""#, r#""schema": "audit""#);
        let unserved = classify(
            &catalog(),
            &["public".into()],
            &message_with_publications(&tickets, &format!("{tickets}, {elsewhere}"), &flags_without("")),
        )
        .expect("a filter outside the served schemas");
        assert!(unserved.changes.is_empty());
    }

    /// A served table whose column list leaves out a column, whether the
    /// list was narrowed or a column was added the list does not name,
    /// stops the feed naming the columns; a list naming every column, or
    /// one on a table of a schema the server does not serve, changes
    /// nothing.
    #[test]
    fn a_column_left_out_of_a_served_table_stops_the_feed() {
        let tickets = published("tickets", TICKETS, &["id"]);
        let listed = |left_out: &str| {
            tickets.replace(
                r#""publications": {}"#,
                &format!(r#""publications": {{"pub": {{"rowFilter": null, "leftOut": [{left_out}]}}}}"#),
            )
        };
        let narrowed = listed(r#""description""#);
        assert_ne!(tickets, narrowed, "the payload carries the list");
        let error = classify(
            &catalog(),
            &["public".into()],
            &message_with_publications(&tickets, &narrowed, &flags_without("")),
        )
        .expect_err("a column left out");
        assert!(
            error.contains("publication `pub` now leaves out columns of `tickets` (description)"),
            "{error}"
        );

        let whole = classify(
            &catalog(),
            &["public".into()],
            &message_with_publications(&tickets, &listed(""), &flags_without("")),
        )
        .expect("a list naming every column");
        assert!(whole.changes.is_empty());

        let elsewhere = narrowed.replace(r#""schema": "public""#, r#""schema": "audit""#);
        let unserved = classify(
            &catalog(),
            &["public".into()],
            &message_with_publications(&tickets, &format!("{tickets}, {elsewhere}"), &flags_without("")),
        )
        .expect("a list outside the served schemas");
        assert!(unserved.changes.is_empty());
    }

    /// A table added with a dot in its name is carried under its quoted
    /// name, never read as schema `weird`'s table `name`.
    #[test]
    fn a_new_table_with_a_dotted_name_is_added_under_its_quoted_name() {
        let tickets = published("tickets", TICKETS, &["id"]);
        let dotted = published("weird.name", &[("id", "int8", None)], &["id"]);
        let classified = classify(
            &catalog(),
            &["public".into()],
            &message(&tickets, &format!("{tickets}, {dotted}")),
        )
        .unwrap();
        assert_eq!(classified.changes.len(), 1, "{:?}", classified.changes);
        assert!(classified.catalog.table("weird.name").is_none());
        let added = classified
            .catalog
            .table_by_source("public", "weird.name")
            .expect("the dotted table is carried");
        assert_eq!(added.name.as_str(), "\"public\".\"weird.name\"");
    }

    /// A column added with a constant default, a table added, both
    /// together; the rest of the schema unchanged is nothing.
    #[test]
    fn additions_are_absorbed() {
        let wider = published(
            "tickets",
            &[
                ("id", "int8", None),
                ("status", "text", None),
                ("owner", "text", Some("'nobody'::text")),
            ],
            &["id"],
        );
        let classified = classify(
            &catalog(),
            &["public".into()],
            &message(&published("tickets", TICKETS, &["id"]), &wider),
        )
        .unwrap();
        let changes = &classified.changes;
        assert_eq!(changes.len(), 1);
        let SchemaChange::ColumnAdded {
            table,
            column,
            value,
            schema,
        } = &changes[0]
        else {
            panic!("{changes:?}");
        };
        assert_eq!(table.as_str(), "tickets");
        assert_eq!(column.name.as_str(), "owner");
        assert_eq!(*value, Value::from("nobody"));
        assert_eq!(
            schema
                .names()
                .iter()
                .map(|c| c.as_str())
                .collect::<Vec<_>>(),
            vec!["id", "owner", "status"],
            "the layout with the column in it"
        );
        let next = &classified.catalog;
        assert!(next.table("tickets").unwrap().column("owner").is_some());
        assert!(
            Arc::ptr_eq(schema, next.table("tickets").unwrap().row_schema()),
            "the change carries the layout the new catalog's rows share"
        );

        let users = published(
            "users",
            &[("id", "text", None), ("name", "text", None)],
            &["id"],
        );
        let both = format!("{wider}, {users}");
        let classified = classify(
            &catalog(),
            &["public".into()],
            &message(&published("tickets", TICKETS, &["id"]), &both),
        )
        .unwrap();
        assert_eq!(classified.changes.len(), 2);
        assert!(
            matches!(&classified.changes[1], SchemaChange::TableAdded { table } if table.name.as_str() == "users")
        );
        assert_eq!(classified.catalog.tables().count(), 2);

        let same = message(
            &published("tickets", TICKETS, &["id"]),
            &published("tickets", TICKETS, &["id"]),
        );
        assert!(
            classify(&catalog(), &["public".into()], &same)
                .unwrap()
                .changes
                .is_empty()
        );
        let elsewhere = message("", &published("users", &[("id", "text", None)], &["id"]));
        assert!(
            classify(&catalog(), &["other".into()], &elsewhere)
                .unwrap()
                .changes
                .is_empty(),
            "a schema not served is not looked at"
        );
        let keyless = message("", &published("notes", &[("id", "text", None)], &[]));
        assert!(
            classify(&catalog(), &["public".into()], &keyless)
                .unwrap()
                .changes
                .is_empty()
        );
    }

    /// Everything else stops the server, with the reason.
    #[test]
    fn other_changes_are_refused_by_name() {
        let before = published("tickets", TICKETS, &["id"]);
        let cases: Vec<(&str, String)> = vec![
            (
                "removed or renamed",
                published("tickets", &[("id", "int8", None)], &["id"]),
            ),
            (
                "removed or renamed",
                published(
                    "tickets",
                    &[("id", "int8", None), ("state", "text", None)],
                    &["id"],
                ),
            ),
            (
                "changed type",
                published(
                    "tickets",
                    &[("id", "int8", None), ("status", "jsonb", None)],
                    &["id"],
                ),
            ),
            ("primary key", published("tickets", TICKETS, &["status"])),
            (
                "expression default",
                published(
                    "tickets",
                    &[
                        ("id", "int8", None),
                        ("status", "text", None),
                        ("at", "timestamptz", Some("now()")),
                    ],
                    &["id"],
                ),
            ),
        ];
        for (expected, after) in cases {
            let error =
                classify(&catalog(), &["public".into()], &message(&before, &after)).unwrap_err();
            assert!(error.contains(expected), "{error}");
        }
        let dropped = message(&before, "");
        let error = classify(&catalog(), &["public".into()], &dropped).unwrap_err();
        assert!(
            error.contains("`tickets` was removed or renamed"),
            "{error}"
        );
        let retyped_within_kind = published(
            "tickets",
            &[("id", "int4", None), ("status", "varchar", None)],
            &["id"],
        );
        assert!(
            classify(
                &catalog(),
                &["public".into()],
                &message(&before, &retyped_within_kind)
            )
            .unwrap()
            .changes
            .is_empty()
        );
    }

    /// A start message and a message without a schema mean nothing.
    #[test]
    fn only_updates_count() {
        let start = DdlMessage::parse(r#"{"type": "ddlStart", "version": 1, "event": {"tag": "ALTER TABLE"}, "context": {"query": "x"}, "previousSchema": null, "schema": {"tables": [], "indexes": []}}"#).unwrap();
        assert!(!start.is_update());
        assert_eq!(start.tag(), "ALTER TABLE");
        let update = message("", "");
        assert!(update.is_update());
    }
}
