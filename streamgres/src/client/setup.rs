use std::collections::BTreeMap;

use serde::de::{self, MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use tokio_postgres::{NoTls, Transaction};

use super::Config;
use super::ddl_triggers::{self, FunctionSpec};
use crate::sync::pg::publication::{PublicationShape, When};
use crate::sync::pg::sql::quote_ident;

const SETUP_LOCK: i64 = 0x5354_524d_4752_4553;

/// How to replace a DDL trigger stack setup refuses, and when not to.
const REINSTALL: &str = "To install the stack this Streamgres version expects, run once on the primary and restart: `server print-ddl-triggers | psql \"$STREAMGRES_MASTER_PG_DSN\"`. If another deployment on this database uses the same STREAMGRES_APP_ID and STREAMGRES_SHARD, give this one its own instead: reinstalling would break the other.";

pub async fn ensure(master_dsn: &str, config: &Config) -> Result<(), String> {
    let schema = config.upstream_schema();
    if !config.schemas.contains(&schema) {
        return Err(format!(
            "STREAMGRES_SCHEMAS must include mutation schema `{schema}`"
        ));
    }

    let (mut client, connection) = tokio_postgres::connect(master_dsn, NoTls)
        .await
        .map_err(|error| format!("connecting to primary database: {error}"))?;
    let connection = tokio::spawn(connection);
    let result = async {
        let tx = client
            .transaction()
            .await
            .map_err(|error| format!("starting database setup: {error}"))?;
        tx.batch_execute("SET LOCAL statement_timeout = '60s'; SET LOCAL lock_timeout = '15s'")
            .await
            .map_err(|error| format!("setting database setup timeouts: {error}"))?;
        tx.query_one("SELECT pg_advisory_xact_lock($1)", &[&SETUP_LOCK])
            .await
            .map_err(|error| format!("waiting for database setup lock: {error}"))?;
        tx.query_one(
            "SELECT pg_advisory_xact_lock($1)",
            &[&ddl_triggers::DDL_LOCK],
        )
        .await
        .map_err(|error| format!("waiting for DDL setup lock: {error}"))?;
        ensure_locked(&tx, config, &schema).await?;
        tx.commit()
            .await
            .map_err(|error| format!("committing database setup: {error}"))
    }
    .await;
    drop(client);
    let _ = connection.await;
    result
}

async fn ensure_locked(tx: &Transaction<'_>, config: &Config, schema: &str) -> Result<(), String> {
    let exists = tx
        .query_opt("SELECT 1 FROM pg_namespace WHERE nspname = $1", &[&schema])
        .await
        .map_err(|error| format!("checking schema `{schema}`: {error}"))?
        .is_some();
    if exists {
        for table in ["clients", "mutations", "publishedSchema"] {
            validate_table(tx, schema, table).await?;
        }
        let tables = tx
            .query(
                "SELECT relname FROM pg_class WHERE relnamespace =
                 (SELECT oid FROM pg_namespace WHERE nspname = $1) AND relkind IN ('r', 'p')",
                &[&schema],
            )
            .await
            .map_err(|error| format!("checking schema `{schema}` tables: {error}"))?
            .into_iter()
            .map(|row| row.get::<_, String>(0))
            .collect::<std::collections::BTreeSet<_>>();
        if tables
            != ["clients", "mutations", "publishedSchema"]
                .map(str::to_owned)
                .into()
        {
            return Err(format!(
                "schema `{schema}` has unexpected tables: {tables:?}"
            ));
        }
    } else {
        let schema_name = quote_ident(schema);
        tx.batch_execute(&format!(
            "CREATE SCHEMA {schema_name};
             CREATE TABLE {schema_name}.\"clients\" (
               \"clientGroupID\" text NOT NULL,
               \"clientID\" text NOT NULL,
               \"lastMutationID\" bigint NOT NULL,
               \"userID\" text,
               PRIMARY KEY (\"clientGroupID\", \"clientID\")
             );
             CREATE TABLE {schema_name}.\"mutations\" (
               \"clientGroupID\" text NOT NULL,
               \"clientID\" text NOT NULL,
               \"mutationID\" bigint NOT NULL,
               \"result\" json NOT NULL,
               PRIMARY KEY (\"clientGroupID\", \"clientID\", \"mutationID\")
             );
             CREATE TABLE {schema_name}.\"publishedSchema\" (
               current json,
               exists boolean NOT NULL DEFAULT true PRIMARY KEY CHECK (exists)
             )"
        ))
        .await
        .map_err(|error| format!("creating schema `{schema}`: {error}"))?;
    }

    for served in &config.schemas {
        if tx
            .query_opt("SELECT 1 FROM pg_namespace WHERE nspname = $1", &[served])
            .await
            .map_err(|error| format!("checking served schema `{served}`: {error}"))?
            .is_none()
        {
            return Err(format!("served schema `{served}` does not exist"));
        }
    }

    let publication = &config.publication;
    let existing = PublicationShape::read(tx, publication, &config.schemas)
        .await
        .map_err(|error| format!("checking publication `{publication}`: {error}"))?;
    if let Some(shape) = existing {
        shape.check(When::Startup)?;
        let published = tx
            .query(
                "SELECT tablename FROM pg_publication_tables
                 WHERE pubname = $1 AND schemaname = $2",
                &[publication, &schema],
            )
            .await
            .map_err(|error| format!("checking publication `{publication}` tables: {error}"))?
            .into_iter()
            .map(|row| row.get::<_, String>(0))
            .collect::<std::collections::BTreeSet<_>>();
        let unpublished: Vec<String> = ["clients", "mutations"]
            .into_iter()
            .filter(|table| !published.contains(*table))
            .map(|table| format!("{}.{}", quote_ident(schema), quote_ident(table)))
            .collect();
        if !unpublished.is_empty() {
            tx.batch_execute(&format!(
                "ALTER PUBLICATION {} ADD TABLE {}",
                quote_ident(publication),
                unpublished.join(", ")
            ))
            .await
            .map_err(|error| {
                format!(
                    "adding {} to publication `{publication}`, which the server follows to confirm mutations: {error}",
                    unpublished.join(", ")
                )
            })?;
        }
    } else {
        let schemas = config
            .schemas
            .iter()
            .map(|schema| quote_ident(schema))
            .collect::<Vec<_>>()
            .join(", ");
        tx.batch_execute(&format!(
            "CREATE PUBLICATION {} FOR TABLES IN SCHEMA {schemas}
             WITH (publish_via_partition_root = true)",
            quote_ident(publication)
        ))
        .await
        .map_err(|error| format!("creating publication `{publication}`: {error}"))?;
    }

    ensure_triggers(tx, config, schema).await?;
    Ok(())
}

async fn ensure_triggers(
    tx: &Transaction<'_>,
    config: &Config,
    schema: &str,
) -> Result<(), String> {
    let specs = ddl_triggers::function_specs(&config.app_id, config.shard, &[&config.publication]);
    if specs.len() != 7 {
        return Err(format!(
            "internal error: expected seven DDL trigger functions, found {}",
            specs.len()
        ));
    }
    let start = format!("{}_ddl_start_{}", config.app_id, config.shard);
    let end = format!("{}_ddl_end_{}", config.app_id, config.shard);
    let mut present = false;
    for spec in &specs {
        let signature = function_signature(schema, spec);
        let exists: bool = tx
            .query_one("SELECT to_regprocedure($1) IS NOT NULL", &[&signature])
            .await
            .map_err(|error| format!("checking DDL function `{signature}`: {error}"))?
            .get(0);
        present |= exists;
    }
    for trigger in [&start, &end] {
        let exists = tx
            .query_opt(
                "SELECT 1 FROM pg_event_trigger WHERE evtname = $1",
                &[trigger],
            )
            .await
            .map_err(|error| format!("checking DDL event trigger `{trigger}`: {error}"))?
            .is_some();
        present |= exists;
    }

    if present {
        validate_triggers(tx, schema, &specs, &start, &end).await?;
    } else {
        let snapshot_populated: bool = tx
            .query_opt(
                &format!(
                    "SELECT current IS NOT NULL FROM {}.\"publishedSchema\"",
                    quote_ident(schema)
                ),
                &[],
            )
            .await
            .map_err(|error| format!("checking published schema baseline: {error}"))?
            .is_some_and(|row| row.get(0));
        if snapshot_populated {
            return Err(format!(
                "schema `{schema}` has a published schema snapshot but no DDL trigger stack; refusing to replace the snapshot. {REINSTALL}"
            ));
        }
        tx.batch_execute(&ddl_triggers::trigger_stack_sql(
            &config.app_id,
            config.shard,
            &[&config.publication],
        ))
        .await
        .map_err(|error| format!("installing DDL event triggers: {error}"))?;
        validate_triggers(tx, schema, &specs, &start, &end).await?;
    }
    Ok(())
}

fn function_signature(schema: &str, spec: &FunctionSpec) -> String {
    format!(
        "{}.{}({})",
        quote_ident(schema),
        quote_ident(&spec.name),
        spec.args.join(", ")
    )
}

fn expected_result(name: &str) -> &'static str {
    match name {
        "get_trigger_context" => "record",
        "notice_ignore" | "update_schemas" => "void",
        "schema_specs" => "json",
        "emit_ddl_start" | "emit_ddl_end" => "event_trigger",
        _ => unreachable!("function specs come from the trigger template"),
    }
}

fn expected_volatility(name: &str) -> &'static str {
    if name == "schema_specs" { "s" } else { "v" }
}

async fn validate_triggers(
    tx: &Transaction<'_>,
    schema: &str,
    specs: &[FunctionSpec],
    start: &str,
    end: &str,
) -> Result<(), String> {
    for spec in specs {
        let signature = function_signature(schema, spec);
        let row = tx
            .query_opt(
                "SELECT p.prosrc, p.provolatile::text, l.lanname,
                        pg_get_function_result(p.oid)
                 FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
                 WHERE p.oid = to_regprocedure($1)",
                &[&signature],
            )
            .await
            .map_err(|error| format!("validating DDL function `{signature}`: {error}"))?
            .ok_or_else(|| {
                format!("DDL trigger stack is incomplete: missing `{signature}`. {REINSTALL}")
            })?;
        let result = expected_result(&spec.name);
        let volatility = expected_volatility(&spec.name);
        if row.get::<_, String>(0) != spec.body
            || row.get::<_, String>(1) != volatility
            || row.get::<_, String>(2) != spec.language
            || row.get::<_, String>(3) != result
        {
            return Err(format!(
                "DDL function `{signature}` differs from what this Streamgres version installs. {REINSTALL}"
            ));
        }
    }

    let start_tags = [
        "ALTER PUBLICATION",
        "ALTER SCHEMA",
        "ALTER TABLE",
        "CREATE INDEX",
        "CREATE TABLE",
        "DROP INDEX",
        "DROP TABLE",
    ];
    let end_tags = [
        "ALTER PUBLICATION",
        "ALTER SCHEMA",
        "ALTER TABLE",
        "COMMENT",
        "CREATE INDEX",
        "CREATE TABLE",
        "DROP INDEX",
        "DROP TABLE",
    ];
    for (name, event, function, expected_tags) in [
        (
            start,
            "ddl_command_start",
            "emit_ddl_start",
            &start_tags[..],
        ),
        (end, "ddl_command_end", "emit_ddl_end", &end_tags[..]),
    ] {
        let row = tx
            .query_opt(
                "SELECT t.evtevent, t.evtenabled::text, t.evttags,
                        n.nspname, p.proname,
                        p.oid = to_regprocedure($2) AS expected_function
                 FROM pg_event_trigger t
                 JOIN pg_proc p ON p.oid = t.evtfoid
                 JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE t.evtname = $1",
                &[
                    &name,
                    &format!("{}.{}()", quote_ident(schema), quote_ident(function)),
                ],
            )
            .await
            .map_err(|error| format!("validating DDL event trigger `{name}`: {error}"))?
            .ok_or_else(|| {
                format!("DDL trigger stack is incomplete: missing `{name}`. {REINSTALL}")
            })?;
        let mut actual_tags = row.get::<_, Option<Vec<String>>>(2).unwrap_or_default();
        actual_tags.sort();
        if row.get::<_, String>(0) != event
            || row.get::<_, String>(1) != "O"
            || actual_tags
                != expected_tags
                    .iter()
                    .map(|tag| (*tag).to_owned())
                    .collect::<Vec<_>>()
            || row.get::<_, String>(3) != schema
            || row.get::<_, String>(4) != function
            || !row.get::<_, bool>(5)
        {
            return Err(format!(
                "DDL event trigger `{name}` differs from what this Streamgres version installs. {REINSTALL}"
            ));
        }
    }
    let baseline = tx
        .query_opt(
            &format!(
                "SELECT current::text, {}.schema_specs()::text
                 FROM {}.\"publishedSchema\"",
                quote_ident(schema),
                quote_ident(schema)
            ),
            &[],
        )
        .await
        .map_err(|error| format!("validating published schema baseline: {error}"))?;
    let matches = match baseline {
        Some(row) => {
            let current: Option<String> = row.get(0);
            current
                .map(|current| {
                    schema_snapshots_match(&current, &row.get::<_, String>(1))
                        .map_err(|error| format!("comparing published schema baseline: {error}"))
                })
                .transpose()?
                .unwrap_or(false)
        }
        None => false,
    };
    if !matches {
        return Err(format!(
            "schema `{schema}` has a missing or stale published schema snapshot: the schema or the publication changed without the DDL triggers seeing it. Dropping and recreating the publication does this, since the triggers only hear ALTER PUBLICATION. {REINSTALL}"
        ));
    }
    Ok(())
}

#[derive(Deserialize, PartialEq)]
struct SchemaSnapshot {
    tables: Vec<TableSnapshot>,
    indexes: Vec<IndexSnapshot>,
    #[serde(flatten)]
    fields: BTreeMap<String, Value>,
}

#[derive(Deserialize, PartialEq)]
struct TableSnapshot {
    schema: String,
    name: String,
    #[serde(flatten)]
    fields: BTreeMap<String, Value>,
}

#[derive(Deserialize, PartialEq)]
struct IndexSnapshot {
    schema: String,
    #[serde(rename = "tableName")]
    table_name: String,
    name: String,
    columns: OrderedObject,
    #[serde(flatten)]
    fields: BTreeMap<String, Value>,
}

#[derive(PartialEq)]
struct OrderedObject(Vec<(String, Value)>);

impl<'de> Deserialize<'de> for OrderedObject {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        struct OrderedObjectVisitor;

        impl<'de> Visitor<'de> for OrderedObjectVisitor {
            type Value = OrderedObject;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("an object with unique keys")
            }

            fn visit_map<M>(self, mut map: M) -> Result<Self::Value, M::Error>
            where
                M: MapAccess<'de>,
            {
                let mut entries = Vec::new();
                while let Some((key, value)) = map.next_entry::<String, Value>()? {
                    if entries.iter().any(|(existing, _)| existing == &key) {
                        return Err(de::Error::custom(format!("duplicate key `{key}`")));
                    }
                    entries.push((key, value));
                }
                Ok(OrderedObject(entries))
            }
        }

        deserializer.deserialize_map(OrderedObjectVisitor)
    }
}

fn schema_snapshots_match(current: &str, expected: &str) -> Result<bool, String> {
    let mut current: SchemaSnapshot = serde_json::from_str(current)
        .map_err(|error| format!("unreadable stored schema snapshot: {error}"))?;
    let mut expected: SchemaSnapshot = serde_json::from_str(expected)
        .map_err(|error| format!("unreadable current schema snapshot: {error}"))?;
    current
        .tables
        .sort_by(|a, b| (&a.schema, &a.name).cmp(&(&b.schema, &b.name)));
    expected
        .tables
        .sort_by(|a, b| (&a.schema, &a.name).cmp(&(&b.schema, &b.name)));
    current.indexes.sort_by(|a, b| {
        (&a.schema, &a.table_name, &a.name).cmp(&(&b.schema, &b.table_name, &b.name))
    });
    expected.indexes.sort_by(|a, b| {
        (&a.schema, &a.table_name, &a.name).cmp(&(&b.schema, &b.table_name, &b.name))
    });
    if current
        .tables
        .windows(2)
        .any(|pair| pair[0].schema == pair[1].schema && pair[0].name == pair[1].name)
        || expected
            .tables
            .windows(2)
            .any(|pair| pair[0].schema == pair[1].schema && pair[0].name == pair[1].name)
        || current.indexes.windows(2).any(|pair| {
            pair[0].schema == pair[1].schema
                && pair[0].table_name == pair[1].table_name
                && pair[0].name == pair[1].name
        })
        || expected.indexes.windows(2).any(|pair| {
            pair[0].schema == pair[1].schema
                && pair[0].table_name == pair[1].table_name
                && pair[0].name == pair[1].name
        })
    {
        return Err("duplicate table or index identity".to_owned());
    }
    Ok(current == expected)
}

async fn validate_table(tx: &Transaction<'_>, schema: &str, table: &str) -> Result<(), String> {
    let name = format!("{}.{}", quote_ident(schema), quote_ident(table));
    let rows = tx
        .query(
            "SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                    pg_get_expr(d.adbin, d.adrelid)
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
             LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
             WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'r'
                   AND c.relpersistence = 'p'
             ORDER BY a.attnum",
            &[&schema, &table],
        )
        .await
        .map_err(|error| format!("checking table {name}: {error}"))?;
    let actual = rows
        .iter()
        .map(|row| {
            (
                row.get::<_, String>(0),
                row.get::<_, String>(1),
                row.get::<_, bool>(2),
                row.get::<_, Option<String>>(3),
            )
        })
        .collect::<Vec<_>>();
    let expected = match table {
        "clients" => vec![
            ("clientGroupID", "text", true, None),
            ("clientID", "text", true, None),
            ("lastMutationID", "bigint", true, None),
            ("userID", "text", false, None),
        ],
        "mutations" => vec![
            ("clientGroupID", "text", true, None),
            ("clientID", "text", true, None),
            ("mutationID", "bigint", true, None),
            ("result", "json", true, None),
        ],
        _ => vec![
            ("current", "json", false, None),
            ("exists", "boolean", true, Some("true")),
        ],
    };
    if actual
        != expected
            .iter()
            .map(|(name, kind, required, default)| {
                (
                    (*name).to_owned(),
                    (*kind).to_owned(),
                    *required,
                    default.map(str::to_owned),
                )
            })
            .collect::<Vec<_>>()
    {
        return Err(format!(
            "table {name} has incompatible columns: expected {expected:?}, found {actual:?}"
        ));
    }

    let constraints = tx
        .query(
            "SELECT contype::text, pg_get_constraintdef(oid)
             FROM pg_constraint WHERE conrelid = to_regclass($1) AND contype IN ('p', 'c')",
            &[&name],
        )
        .await
        .map_err(|error| format!("checking table {name} constraints: {error}"))?
        .into_iter()
        .map(|row| (row.get::<_, String>(0), row.get::<_, String>(1)))
        .collect::<Vec<_>>();
    let key = match table {
        "clients" => "PRIMARY KEY (\"clientGroupID\", \"clientID\")",
        "mutations" => "PRIMARY KEY (\"clientGroupID\", \"clientID\", \"mutationID\")",
        _ => "PRIMARY KEY (\"exists\")",
    };
    if constraints.len() != if table == "publishedSchema" { 2 } else { 1 }
        || !constraints
            .iter()
            .any(|(kind, definition)| kind == "p" && definition == key)
        || (table == "publishedSchema"
            && !constraints
                .iter()
                .any(|(kind, definition)| kind == "c" && definition == "CHECK (\"exists\")"))
    {
        return Err(format!(
            "table {name} has incompatible constraints: expected primary key {key}, found {constraints:?}"
        ));
    }
    let indexes: i64 = tx
        .query_one(
            "SELECT count(*) FROM pg_index WHERE indrelid = to_regclass($1)",
            &[&name],
        )
        .await
        .map_err(|error| format!("checking table {name} indexes: {error}"))?
        .get(0);
    if indexes != 1 {
        return Err(format!(
            "table {name} has {indexes} indexes; expected only its primary key"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// DDL event triggers are database-wide, so two setups against the same
    /// database interleave: one test's `DROP SCHEMA` fires the other's trigger
    /// while it is reinstalling its functions. The DB tests take this instead
    /// of racing.
    static DB_SETUP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// Whether `name` is an app id one of the DB tests below generates: a
    /// fixed prefix and a 32-character hex tag (the fresh-setup test's
    /// sharing deployment appends x). The sweep only ever drops
    /// stacks whose app id matches, so a real deployment sharing the
    /// database is left alone.
    fn is_test_app_id(name: &str) -> bool {
        fn is_tag(tag: &str) -> bool {
            tag.len() == 32 && tag.bytes().all(|byte| byte.is_ascii_hexdigit())
        }
        for prefix in ["sgtest", "sgfilter", "sgupg"] {
            if let Some(tag) = name.strip_prefix(prefix) {
                return is_tag(tag) || tag.strip_suffix('x').is_some_and(is_tag);
            }
        }
        name.strip_prefix("sgshape").is_some_and(|rest| {
            rest.len() == 33 && rest.as_bytes()[0].is_ascii_digit() && is_tag(&rest[1..])
        })
    }

    /// The statements that remove one test app's whole stack. Every drop is
    /// `IF EXISTS`, so running this after a test that already cleaned up,
    /// or after one that failed partway through setup, is a no-op for
    /// whatever is already gone. Event triggers go first: they are
    /// database-wide and fire on every later DDL statement until dropped.
    fn app_cleanup_sql(app: &str) -> String {
        format!(
            "DROP EVENT TRIGGER IF EXISTS {}; \
             DROP EVENT TRIGGER IF EXISTS {}; \
             DROP PUBLICATION IF EXISTS {}; \
             DROP SCHEMA IF EXISTS {} CASCADE",
            quote_ident(&format!("{app}_ddl_start_0")),
            quote_ident(&format!("{app}_ddl_end_0")),
            quote_ident(&format!("{app}_pub")),
            quote_ident(&format!("{app}_0")),
        )
    }

    /// Removes the stacks earlier DB test runs left behind, so a failed or
    /// interrupted run cannot slow or break this one. Setup tests already
    /// cannot run concurrently against one database (their event triggers
    /// are database-wide), so anything matching a test app id here is a
    /// leftover, not another run in progress.
    async fn sweep_stale_test_stacks(client: &tokio_postgres::Client) {
        let mut apps = std::collections::BTreeSet::new();
        let triggers = client
            .query("SELECT evtname FROM pg_event_trigger", &[])
            .await
            .unwrap();
        for row in triggers {
            let name: String = row.get(0);
            for suffix in ["_ddl_start_0", "_ddl_end_0"] {
                if let Some(app) = name.strip_suffix(suffix)
                    && is_test_app_id(app)
                {
                    apps.insert(app.to_owned());
                }
            }
        }
        let schemas = client
            .query("SELECT nspname FROM pg_namespace", &[])
            .await
            .unwrap();
        for row in schemas {
            let name: String = row.get(0);
            if let Some(app) = name.strip_suffix("_0")
                && is_test_app_id(app)
            {
                apps.insert(app.to_owned());
            }
        }
        let publications = client
            .query("SELECT pubname FROM pg_publication", &[])
            .await
            .unwrap();
        for row in publications {
            let name: String = row.get(0);
            if let Some(app) = name.strip_suffix("_pub")
                && is_test_app_id(app)
            {
                apps.insert(app.to_owned());
            }
        }
        for app in apps {
            // One leftover that cannot be dropped (e.g. owned by another
            // role) must not fail every setup test; log it and move on.
            if let Err(err) = client.batch_execute(&app_cleanup_sql(&app)).await {
                eprintln!("skipping stale test stack {app} that could not be dropped: {err}");
            }
        }
    }

    /// Drops a DB test's stack when the test ends, however it ends. A
    /// panic unwinds through here while the test runtime is still alive;
    /// the cleanup runs on its own thread with its own runtime because
    /// `Drop` cannot await. A killed process cannot run this, which is
    /// what `sweep_stale_test_stacks` at the next run covers.
    struct TestStackCleanup {
        dsn: String,
        statements: Vec<String>,
    }

    impl TestStackCleanup {
        /// Guards the stacks of `apps`, plus any extra `statements` (probe
        /// tables and the like) run after the stacks are gone.
        fn new(dsn: &str, apps: &[String], statements: Vec<String>) -> Self {
            let mut all: Vec<String> = apps.iter().map(|app| app_cleanup_sql(app)).collect();
            all.extend(statements);
            Self {
                dsn: dsn.to_owned(),
                statements: all,
            }
        }
    }

    impl Drop for TestStackCleanup {
        fn drop(&mut self) {
            let dsn = std::mem::take(&mut self.dsn);
            let statements = std::mem::take(&mut self.statements);
            let cleanup = std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                runtime.block_on(async {
                    let (client, connection) =
                        tokio_postgres::connect(&dsn, NoTls).await.unwrap();
                    let connection = tokio::spawn(connection);
                    for statement in &statements {
                        client.batch_execute(statement).await.unwrap();
                    }
                    drop(client);
                    connection.await.unwrap().unwrap();
                });
            });
            if cleanup.join().is_err() {
                eprintln!("setup test cleanup failed; the next run sweeps the leftovers");
            }
        }
    }

    #[test]
    fn test_app_ids_are_recognised_and_real_ones_are_not() {
        let tag = "0123456789abcdef0123456789abcdef";
        assert!(is_test_app_id(&format!("sgtest{tag}")));
        assert!(is_test_app_id(&format!("sgtest{tag}x")));
        assert!(is_test_app_id(&format!("sgshape2{tag}")));
        assert!(is_test_app_id(&format!("sgfilter{tag}")));
        assert!(is_test_app_id(&format!("sgupg{tag}")));
        assert!(!is_test_app_id("sgtest"));
        assert!(!is_test_app_id("myapp"));
        assert!(!is_test_app_id(&format!("sgtest{tag}extra")));
        assert!(!is_test_app_id("sgtest0123456789abcdef0123456789abcdeg"));
    }

    #[test]
    fn app_cleanup_drops_triggers_before_publication_and_schema() {
        let sql = app_cleanup_sql("sgtest0123456789abcdef0123456789abcdef");
        let trigger = sql.find("DROP EVENT TRIGGER").unwrap();
        let publication = sql.find("DROP PUBLICATION").unwrap();
        let schema = sql.find("DROP SCHEMA").unwrap();
        assert!(trigger < publication && publication < schema, "{sql}");
        assert_eq!(sql.matches("IF EXISTS").count(), 4, "{sql}");
    }

    #[test]
    fn schema_snapshot_comparison_ignores_object_and_collection_order() {
        let stored = r#"{"indexes":[{"schema":"public","tableName":"b","name":"b_idx","unique":false,"columns":{"id":"ASC"}},{"columns":{"id":"ASC"},"name":"a_idx","tableName":"a","schema":"public","unique":false}],"tables":[{"schema":"public","name":"b","primaryKey":["id"],"columns":{"id":{"pos":1,"dataType":"int8"}}},{"columns":{"id":{"dataType":"int8","pos":1}},"primaryKey":["id"],"name":"a","schema":"public"}]}"#;
        let actual = r#"{"tables":[{"name":"a","schema":"public","columns":{"id":{"pos":1,"dataType":"int8"}},"primaryKey":["id"]},{"columns":{"id":{"dataType":"int8","pos":1}},"name":"b","primaryKey":["id"],"schema":"public"}],"indexes":[{"unique":false,"name":"a_idx","columns":{"id":"ASC"},"tableName":"a","schema":"public"},{"name":"b_idx","schema":"public","columns":{"id":"ASC"},"unique":false,"tableName":"b"}]}"#;
        assert!(schema_snapshots_match(stored, actual).unwrap());
    }

    #[test]
    fn schema_snapshot_comparison_preserves_key_and_index_column_order() {
        let stored = r#"{"tables":[{"schema":"public","name":"items","primaryKey":["tenantId","id"],"columns":{}}],"indexes":[{"schema":"public","tableName":"items","name":"items_idx","columns":{"tenantId":"ASC","id":"DESC"}}]}"#;
        let reordered_primary_key = r#"{"tables":[{"schema":"public","name":"items","primaryKey":["id","tenantId"],"columns":{}}],"indexes":[{"schema":"public","tableName":"items","name":"items_idx","columns":{"tenantId":"ASC","id":"DESC"}}]}"#;
        let reordered_index_columns = r#"{"tables":[{"schema":"public","name":"items","primaryKey":["tenantId","id"],"columns":{}}],"indexes":[{"schema":"public","tableName":"items","name":"items_idx","columns":{"id":"DESC","tenantId":"ASC"}}]}"#;
        assert!(!schema_snapshots_match(stored, reordered_primary_key).unwrap());
        assert!(!schema_snapshots_match(stored, reordered_index_columns).unwrap());
    }

    /// A first start against a publication made beforehand, in any shape,
    /// succeeds and adds the mutation tables to it when it lacks them.
    #[tokio::test]
    async fn first_setup_accepts_any_publication_shape_and_adds_the_mutation_tables() {
        let Ok(dsn) = std::env::var("STREAMGRES_SETUP_TEST_DSN") else {
            return;
        };
        let _guard = DB_SETUP.lock().await;
        let (client, connection) = tokio_postgres::connect(&dsn, NoTls).await.unwrap();
        let connection = tokio::spawn(connection);
        sweep_stale_test_stacks(&client).await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let extra = format!("sgextra{tag}");
        let apps: Vec<String> = (0..4).map(|index| format!("sgshape{index}{tag}")).collect();
        let _cleanup = TestStackCleanup::new(
            &dsn,
            &apps,
            vec![format!(
                "DROP TABLE IF EXISTS public.{}; DROP SCHEMA IF EXISTS {} CASCADE",
                quote_ident(&format!("sgprobe{tag}")),
                quote_ident(&extra)
            )],
        );
        let probe = format!("public.{}", quote_ident(&format!("sgprobe{tag}")));
        client
            .batch_execute(&format!(
                "CREATE SCHEMA {}; CREATE TABLE {probe} (id bigint PRIMARY KEY)",
                quote_ident(&extra)
            ))
            .await
            .unwrap();
        for (index, shape) in [
            "FOR ALL TABLES".to_owned(),
            format!("FOR TABLES IN SCHEMA public, {}", quote_ident(&extra)),
            format!("FOR TABLE {probe}"),
            format!(
                "FOR TABLES IN SCHEMA {}, TABLE {probe}",
                quote_ident(&extra)
            ),
        ]
        .into_iter()
        .enumerate()
        {
            let app = format!("sgshape{index}{tag}");
            let schema = format!("{app}_0");
            let publication = format!("{app}_pub");
            let schemas = format!("public,{schema}");
            client
                .batch_execute(&format!(
                    "CREATE PUBLICATION {} {shape} WITH (publish_via_partition_root = true)",
                    quote_ident(&publication)
                ))
                .await
                .unwrap();
            let config = Config::from_lookup(|name| match name {
                "STREAMGRES_PG_DSN" | "STREAMGRES_MASTER_PG_DSN" => Some(dsn.clone()),
                "STREAMGRES_QUERY_URL" => Some("http://localhost/query".to_owned()),
                "STREAMGRES_MUTATE_URL" => Some("http://localhost/push".to_owned()),
                "STREAMGRES_APP_ID" => Some(app.clone()),
                "STREAMGRES_SCHEMAS" => Some(schemas.clone()),
                "STREAMGRES_PUBLICATION" => Some(publication.clone()),
                _ => None,
            })
            .unwrap();
            ensure(&dsn, &config)
                .await
                .unwrap_or_else(|error| panic!("{shape}: {error}"));
            ensure(&dsn, &config)
                .await
                .unwrap_or_else(|error| panic!("{shape}, again: {error}"));
            let published: i64 = client
                .query_one(
                    "SELECT count(*) FROM pg_publication_tables
                     WHERE pubname = $1 AND schemaname = $2
                       AND tablename IN ('clients', 'mutations')",
                    &[&publication, &schema],
                )
                .await
                .unwrap()
                .get(0);
            assert_eq!(published, 2, "{shape}");
            client.batch_execute(&app_cleanup_sql(&app)).await.unwrap();
        }
        client
            .batch_execute(&format!(
                "DROP TABLE {probe}; DROP SCHEMA {}",
                quote_ident(&extra)
            ))
            .await
            .unwrap();
        drop(client);
        connection.await.unwrap().unwrap();
    }

    /// Setup refuses a publication that breaks a publication rule before
    /// it changes anything: a row filter on a served table, here. The
    /// publication is left as it was, without the mutation tables, and
    /// the mutation schema is not created.
    #[tokio::test]
    async fn setup_refuses_a_row_filter_on_a_served_table_and_changes_nothing() {
        let Ok(dsn) = std::env::var("STREAMGRES_SETUP_TEST_DSN") else {
            return;
        };
        let _guard = DB_SETUP.lock().await;
        let (client, connection) = tokio_postgres::connect(&dsn, NoTls).await.unwrap();
        let connection = tokio::spawn(connection);
        sweep_stale_test_stacks(&client).await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let app = format!("sgfilter{tag}");
        let _cleanup = TestStackCleanup::new(
            &dsn,
            std::slice::from_ref(&app),
            vec![format!(
                "DROP TABLE IF EXISTS public.{}",
                quote_ident(&format!("sgfiltered{tag}"))
            )],
        );
        let schema = format!("{app}_0");
        let publication = format!("{app}_pub");
        let table = format!("sgfiltered{tag}");
        client
            .batch_execute(&format!(
                "CREATE TABLE public.{t} (id bigint PRIMARY KEY);
                 CREATE PUBLICATION {p} FOR TABLE public.{t} WHERE (id > 0)
                   WITH (publish_via_partition_root = true)",
                t = quote_ident(&table),
                p = quote_ident(&publication)
            ))
            .await
            .unwrap();
        let config = Config::from_lookup(|name| match name {
            "STREAMGRES_PG_DSN" | "STREAMGRES_MASTER_PG_DSN" => Some(dsn.clone()),
            "STREAMGRES_QUERY_URL" => Some("http://localhost/query".to_owned()),
            "STREAMGRES_MUTATE_URL" => Some("http://localhost/push".to_owned()),
            "STREAMGRES_APP_ID" => Some(app.clone()),
            "STREAMGRES_SCHEMAS" => Some(format!("public,{schema}")),
            "STREAMGRES_PUBLICATION" => Some(publication.clone()),
            _ => None,
        })
        .unwrap();
        let outcome = ensure(&dsn, &config).await;
        let published: i64 = client
            .query_one(
                "SELECT count(*) FROM pg_publication_tables WHERE pubname = $1",
                &[&publication],
            )
            .await
            .unwrap()
            .get(0);
        let created = client
            .query_opt("SELECT 1 FROM pg_namespace WHERE nspname = $1", &[&schema])
            .await
            .unwrap()
            .is_some();
        client
            .batch_execute(&format!(
                "DROP PUBLICATION {}; DROP TABLE public.{}; DROP SCHEMA IF EXISTS {} CASCADE",
                quote_ident(&publication),
                quote_ident(&table),
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        drop(client);
        connection.await.unwrap().unwrap();

        let error = outcome.unwrap_err();
        assert!(
            error.contains(&format!("has a row filter on `{table}` (id > 0)")),
            "{error}"
        );
        assert_eq!(published, 1, "the mutation tables were not added");
        assert!(!created, "the mutation schema was not created");
    }

    #[tokio::test]
    async fn fresh_setup_is_repeatable_and_existing_tables_are_validated() {
        let Ok(dsn) = std::env::var("STREAMGRES_SETUP_TEST_DSN") else {
            return;
        };
        let _guard = DB_SETUP.lock().await;
        let (client, connection) = tokio_postgres::connect(&dsn, NoTls).await.unwrap();
        let connection = tokio::spawn(connection);
        sweep_stale_test_stacks(&client).await;
        let app = format!("sgtest{}", uuid::Uuid::new_v4().simple());
        let _cleanup = TestStackCleanup::new(&dsn, &[format!("{app}x"), app.clone()], Vec::new());
        let schema = format!("{app}_0");
        let publication = format!("{app}_pub");
        let schemas = format!("public,{schema}");
        let config = Config::from_lookup(|name| match name {
            "STREAMGRES_PG_DSN" | "STREAMGRES_MASTER_PG_DSN" => Some(dsn.clone()),
            "STREAMGRES_QUERY_URL" => Some("http://localhost/query".to_owned()),
            "STREAMGRES_MUTATE_URL" => Some("http://localhost/push".to_owned()),
            "STREAMGRES_APP_ID" => Some(app.clone()),
            "STREAMGRES_SCHEMAS" => Some(schemas.clone()),
            "STREAMGRES_PUBLICATION" => Some(publication.clone()),
            _ => None,
        })
        .unwrap();
        let (first, second) = tokio::join!(ensure(&dsn, &config), ensure(&dsn, &config));
        first.unwrap();
        second.unwrap();
        ensure(&dsn, &config).await.unwrap();

        client
            .batch_execute(&format!(
                "UPDATE {}.\"publishedSchema\" SET current = json_build_object(
                   'indexes', (SELECT COALESCE(json_agg(item ORDER BY item->>'schema' DESC, item->>'tableName' DESC, item->>'name' DESC), '[]'::json)
                              FROM json_array_elements(current->'indexes') AS i(item)),
                   'tables', (SELECT COALESCE(json_agg(item ORDER BY item->>'schema' DESC, item->>'name' DESC), '[]'::json)
                              FROM json_array_elements(current->'tables') AS t(item)),
                   'publications', current->'publications'
                 )",
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        ensure(&dsn, &config).await.unwrap();

        let probe = format!("{}.ddl_probe", quote_ident(&schema));
        client
            .batch_execute(&format!(
                "CREATE TABLE {probe} (id bigint PRIMARY KEY, value text);
                 ALTER TABLE {probe} ADD COLUMN probe_added text DEFAULT 'ok';"
            ))
            .await
            .unwrap();
        let added: bool = client
            .query_one(
                &format!(
                    "SELECT EXISTS (
                       SELECT 1 FROM {}.\"publishedSchema\",
                            LATERAL jsonb_array_elements(current::jsonb->'tables') AS t(item)
                       WHERE item->>'schema' = $1 AND item->>'name' = 'ddl_probe'
                         AND item->'columns' ? 'probe_added'
                     )",
                    quote_ident(&schema)
                ),
                &[&schema],
            )
            .await
            .unwrap()
            .get(0);
        assert!(added);
        let index = format!("{}.ddl_probe_idx", quote_ident(&schema));
        client
            .batch_execute(&format!(
                "CREATE INDEX ddl_probe_idx ON {probe} (probe_added)"
            ))
            .await
            .unwrap();
        let index_added: bool = client
            .query_one(
                &format!(
                    "SELECT EXISTS (
                       SELECT 1 FROM {}.\"publishedSchema\",
                            LATERAL jsonb_array_elements(current::jsonb->'indexes') AS i(item)
                       WHERE item->>'schema' = $1 AND item->>'name' = 'ddl_probe_idx'
                     )",
                    quote_ident(&schema)
                ),
                &[&schema],
            )
            .await
            .unwrap()
            .get(0);
        assert!(index_added);
        client
            .batch_execute(&format!("DROP INDEX {index}; DROP TABLE {probe}"))
            .await
            .unwrap();

        client
            .batch_execute(&format!(
                "ALTER PUBLICATION {} SET (publish = 'insert')",
                quote_ident(&publication)
            ))
            .await
            .unwrap();
        assert!(
            ensure(&dsn, &config)
                .await
                .unwrap_err()
                .contains("publication")
        );
        client
            .batch_execute(&format!(
                "ALTER PUBLICATION {} SET (publish = 'insert, update, delete, truncate')",
                quote_ident(&publication)
            ))
            .await
            .unwrap();
        client
            .batch_execute(&format!(
                "ALTER PUBLICATION {} SET (publish_via_partition_root = false)",
                quote_ident(&publication)
            ))
            .await
            .unwrap();
        assert!(
            ensure(&dsn, &config)
                .await
                .unwrap_err()
                .contains("publish_via_partition_root = true")
        );
        client
            .batch_execute(&format!(
                "ALTER PUBLICATION {} SET (publish_via_partition_root = true)",
                quote_ident(&publication)
            ))
            .await
            .unwrap();
        ensure(&dsn, &config).await.unwrap();

        // A stack that differs (here, a function edited by hand; after an
        // upgrade, an older version's) is refused with the command that
        // replaces it, and what that command prints, run by hand, is
        // accepted.
        client
            .batch_execute(&format!(
                "CREATE OR REPLACE FUNCTION {}.get_trigger_context()
                 RETURNS record AS $$
                 DECLARE result record;
                 BEGIN SELECT 'edited' AS \"query\" INTO result; RETURN result; END
                 $$ LANGUAGE plpgsql",
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        let refused = ensure(&dsn, &config).await.unwrap_err();
        assert!(refused.contains("get_trigger_context"), "{refused}");
        assert!(refused.contains("server print-ddl-triggers"), "{refused}");
        let identity = crate::client::TriggerIdentity::from_lookup(&|name: &str| match name {
            "STREAMGRES_APP_ID" => Some(app.clone()),
            "STREAMGRES_PUBLICATION" => Some(publication.clone()),
            _ => None,
        })
        .unwrap();
        client
            .batch_execute(&identity.trigger_stack_sql())
            .await
            .unwrap();
        ensure(&dsn, &config).await.unwrap();

        // A second deployment, with its own app ID, can share the
        // publication: its mutation tables are added, and the first
        // deployment's setup still validates.
        let mut sharing = config.clone();
        sharing.app_id.push('x');
        let other_schema = sharing.upstream_schema();
        sharing.schemas = vec!["public".to_owned(), other_schema.clone()];
        ensure(&dsn, &sharing).await.unwrap();
        ensure(&dsn, &config).await.unwrap();
        client
            .batch_execute(&format!(
                "DROP EVENT TRIGGER IF EXISTS {}; DROP EVENT TRIGGER IF EXISTS {}; DROP SCHEMA {} CASCADE",
                quote_ident(&format!("{}x_ddl_start_0", app)),
                quote_ident(&format!("{}x_ddl_end_0", app)),
                quote_ident(&other_schema)
            ))
            .await
            .unwrap();
        client
            .batch_execute(&format!(
                "ALTER TABLE {}.\"clients\" ADD COLUMN extra text",
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        assert!(
            ensure(&dsn, &config)
                .await
                .unwrap_err()
                .contains("incompatible columns")
        );
        client
            .batch_execute(&format!(
                "DROP PUBLICATION {}; DROP EVENT TRIGGER IF EXISTS {}; DROP EVENT TRIGGER IF EXISTS {}; DROP SCHEMA {} CASCADE",
                quote_ident(&publication),
                quote_ident(&format!("{app}_ddl_start_0")),
                quote_ident(&format!("{app}_ddl_end_0")),
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        drop(client);
        connection.await.unwrap().unwrap();
    }

    /// An installation whose trigger functions came from an older build is
    /// refused, never rewritten by startup: two versions sharing a database
    /// would otherwise rewrite each other's stack. The reinstall the refusal
    /// names replaces the bodies and recomputes the stored schema snapshot
    /// so the new fields land, after which startup accepts it and the next
    /// `ensure` is a no-op.
    #[tokio::test]
    async fn an_older_trigger_stack_is_refused_until_reinstalled() {
        let Ok(dsn) = std::env::var("STREAMGRES_SETUP_TEST_DSN") else {
            return;
        };
        let _guard = DB_SETUP.lock().await;
        let (client, connection) = tokio_postgres::connect(&dsn, NoTls).await.unwrap();
        let connection = tokio::spawn(connection);
        sweep_stale_test_stacks(&client).await;
        let app = format!("sgupg{}", uuid::Uuid::new_v4().simple());
        let _cleanup = TestStackCleanup::new(
            &dsn,
            std::slice::from_ref(&app),
            vec![format!(
                "DROP TABLE IF EXISTS {}; DROP DOMAIN IF EXISTS {}",
                quote_ident(&format!("{app}_ledger")),
                quote_ident(&format!("{app}_cents"))
            )],
        );
        let schema = format!("{app}_0");
        let publication = format!("{app}_pub");
        let schemas = format!("public,{schema}");
        let config = Config::from_lookup(|name| match name {
            "STREAMGRES_PG_DSN" | "STREAMGRES_MASTER_PG_DSN" => Some(dsn.clone()),
            "STREAMGRES_QUERY_URL" => Some("http://localhost/query".to_owned()),
            "STREAMGRES_MUTATE_URL" => Some("http://localhost/push".to_owned()),
            "STREAMGRES_APP_ID" => Some(app.clone()),
            "STREAMGRES_SCHEMAS" => Some(schemas.clone()),
            "STREAMGRES_PUBLICATION" => Some(publication.clone()),
            _ => None,
        })
        .unwrap();
        let specs = ddl_triggers::function_specs(&config.app_id, config.shard, &[&publication]);
        let current_body = specs
            .iter()
            .find(|s| s.name == "schema_specs")
            .expect("schema_specs is one of the seven")
            .body
            .clone();

        // A domain-backed column, so the refreshed snapshot has something the
        // older payload never carried: the resolved base type of a domain.
        let domain = format!("{app}_cents");
        let ledger = format!("{app}_ledger");
        client
            .batch_execute(&format!(
                "CREATE DOMAIN {domain} AS bigint;
                 CREATE TABLE {ledger} (id bigint PRIMARY KEY, amount {domain});"
            ))
            .await
            .unwrap();

        // 1. Fresh install: the current stack is present and valid.
        ensure(&dsn, &config).await.unwrap();

        // 2. Overwrite `schema_specs` with an older body. The signature,
        //    language, volatility and result stay the same — only the body
        //    differs, which is exactly how a pre-upgrade install looks.
        client
            .batch_execute(&format!(
                "CREATE OR REPLACE FUNCTION {}.\"schema_specs\"() \
                 RETURNS JSON STABLE AS $$ \
                   SELECT json_build_object('tables', '[]'::json, 'indexes', '[]'::json) \
                 $$ LANGUAGE sql",
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        let stale: String = client
            .query_one(
                "SELECT prosrc FROM pg_proc WHERE proname = 'schema_specs' \
                 AND pronamespace = to_regnamespace($1)",
                &[&schema],
            )
            .await
            .unwrap()
            .get(0);
        assert_ne!(stale, current_body, "the test really did install an older body");

        // 3. Startup refuses it, naming the function and the reinstall, and
        //    leaves it as it is; the reinstall, run by hand, is accepted.
        let refused = ensure(&dsn, &config).await.unwrap_err();
        assert!(refused.contains("schema_specs"), "{refused}");
        assert!(refused.contains("server print-ddl-triggers"), "{refused}");
        let untouched: String = client
            .query_one(
                "SELECT prosrc FROM pg_proc WHERE proname = 'schema_specs' \
                 AND pronamespace = to_regnamespace($1)",
                &[&schema],
            )
            .await
            .unwrap()
            .get(0);
        assert_eq!(untouched, stale, "startup does not rewrite the stack");
        client
            .batch_execute(&ddl_triggers::trigger_stack_sql(
                &config.app_id,
                config.shard,
                &[&config.publication],
            ))
            .await
            .unwrap();
        ensure(&dsn, &config).await.unwrap();

        // 4. The body is the current one again.
        let restored: String = client
            .query_one(
                "SELECT prosrc FROM pg_proc WHERE proname = 'schema_specs' \
                 AND pronamespace = to_regnamespace($1)",
                &[&schema],
            )
            .await
            .unwrap()
            .get(0);
        assert_eq!(restored, current_body, "the reinstall restored the current body");

        // 5. The stored snapshot was recomputed by the new function and now
        //    carries the fields an older payload never had, so the engine and
        //    the schema-change handler classify a domain the same way.
        let refreshed: String = client
            .query_one(
                &format!(
                    "SELECT current::text FROM {}.\"publishedSchema\"",
                    quote_ident(&schema)
                ),
                &[],
            )
            .await
            .unwrap()
            .get(0);
        let live: String = client
            .query_one(
                &format!("SELECT {}.schema_specs()::text", quote_ident(&schema)),
                &[],
            )
            .await
            .unwrap()
            .get(0);
        assert!(
            schema_snapshots_match(&refreshed, &live).unwrap(),
            "the stored snapshot matches what the reinstalled function computes"
        );
        let parsed: Value = serde_json::from_str(&refreshed).unwrap();
        let table = parsed["tables"]
            .as_array()
            .and_then(|tables| {
                tables.iter().find(|t| t["name"].as_str() == Some(ledger.as_str()))
            })
            .expect("the ledger table is in the snapshot");
        let amount = &table["columns"]["amount"];
        assert_eq!(
            amount["baseTypeOID"], 20,
            "the refreshed snapshot resolves the domain to bigint's OID"
        );
        assert_eq!(
            amount["isArray"], false,
            "a domain over a scalar is not an array"
        );
        assert!(amount.get("baseSendsText").is_some());

        // 6. A later migration on that table is recorded, not misread as a
        //    type change — the thing that failed while startup and DDL
        //    classified the domain differently.
        client
            .batch_execute(&format!(
                "ALTER TABLE {ledger} ADD COLUMN note text DEFAULT 'ok'"
            ))
            .await
            .unwrap();
        let widened: bool = client
            .query_one(
                &format!(
                    "SELECT EXISTS (
                       SELECT 1 FROM {}.\"publishedSchema\",
                            LATERAL jsonb_array_elements(current::jsonb->'tables') AS t(item)
                       WHERE item->>'name' = $1
                         AND item->'columns' ? 'note'
                         AND item->'columns'->'amount'->>'baseTypeOID' = '20'
                     )",
                    quote_ident(&schema)
                ),
                &[&ledger],
            )
            .await
            .unwrap()
            .get(0);
        assert!(
            widened,
            "the reinstalled stack records an added column and keeps the domain's base type"
        );

        // 7. Idempotent: a further startup is a no-op, not another rewrite.
        let before: String = client
            .query_one(
                &format!(
                    "SELECT current::text FROM {}.\"publishedSchema\"",
                    quote_ident(&schema)
                ),
                &[],
            )
            .await
            .unwrap()
            .get(0);
        ensure(&dsn, &config).await.unwrap();
        let after: String = client
            .query_one(
                &format!(
                    "SELECT current::text FROM {}.\"publishedSchema\"",
                    quote_ident(&schema)
                ),
                &[],
            )
            .await
            .unwrap()
            .get(0);
        assert_eq!(before, after, "a second startup does not rewrite the snapshot");

        // 8. A body edited out from under an up-to-date install is refused
        //    too: the check is not one-shot.
        client
            .batch_execute(&format!(
                "CREATE OR REPLACE FUNCTION {}.\"schema_specs\"() \
                 RETURNS JSON STABLE AS $$ SELECT NULL::json $$ LANGUAGE sql",
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        let refused = ensure(&dsn, &config).await.unwrap_err();
        assert!(refused.contains("schema_specs"), "{refused}");

        client
            .batch_execute(&format!(
                "DROP TABLE {ledger}; DROP DOMAIN {domain}; \
                 DROP PUBLICATION {}; DROP EVENT TRIGGER IF EXISTS {}; DROP EVENT TRIGGER IF EXISTS {}; DROP SCHEMA {} CASCADE",
                quote_ident(&publication),
                quote_ident(&format!("{app}_ddl_start_0")),
                quote_ident(&format!("{app}_ddl_end_0")),
                quote_ident(&schema)
            ))
            .await
            .unwrap();
        drop(client);
        connection.await.unwrap().unwrap();
    }
}
