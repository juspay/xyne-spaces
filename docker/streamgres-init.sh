#!/bin/sh
set -e

# Prepares a database Streamgres has never served (the test stack's fresh
# Postgres) so the sync server can start. zero-cache created these objects
# itself on first run; Streamgres writes nothing to the database it follows,
# so they are created here, once, after the backend's migrations.
#
#   - the zero_0 mutation-tracking tables the backend's push handler writes to
#     (the dashboard's Zero client uses the default app id "zero", shard 0)
#   - the publication the change feed streams
#   - the schema-change event triggers the server refuses to start without
#
# Every statement is idempotent, so a reused postgres volume is fine.
#
# The trigger stack is streamgres/scripts/sql/ddl-triggers.sql, which is
# written for app "xyne"; it is renamed to app "zero" here rather than kept as
# a second copy that could drift (see trigger_stack_sql in
# streamgres/src/client/ddl_triggers.rs).

: "${PGHOST:?PGHOST must be set}"
TRIGGER_SQL="${TRIGGER_SQL:-/streamgres-sql/ddl-triggers.sql}"

echo "Preparing the database for Streamgres..."

psql -v ON_ERROR_STOP=1 -q <<-'EOSQL'
    CREATE SCHEMA IF NOT EXISTS zero_0;
    CREATE TABLE IF NOT EXISTS zero_0.clients (
        "clientGroupID" text NOT NULL,
        "clientID" text NOT NULL,
        "lastMutationID" int8 NOT NULL,
        "userID" text,
        PRIMARY KEY ("clientGroupID", "clientID")
    );
    CREATE TABLE IF NOT EXISTS zero_0.mutations (
        "clientGroupID" text NOT NULL,
        "clientID" text NOT NULL,
        "mutationID" int8 NOT NULL,
        result json NOT NULL,
        PRIMARY KEY ("clientGroupID", "clientID", "mutationID")
    );
    DO $$
    BEGIN
        IF NOT EXISTS (SELECT FROM pg_publication WHERE pubname = 'xyne_sync_pub') THEN
            CREATE PUBLICATION xyne_sync_pub FOR ALL TABLES;
        END IF;
    END
    $$;
EOSQL

sed -e 's/xyne_0/zero_0/g' \
    -e 's/xyne_ddl_/zero_ddl_/g' \
    -e 's#xyne/0/ddl#zero/0/ddl#g' \
    "$TRIGGER_SQL" | psql -v ON_ERROR_STOP=1 -q

echo "Streamgres database preparation complete."
