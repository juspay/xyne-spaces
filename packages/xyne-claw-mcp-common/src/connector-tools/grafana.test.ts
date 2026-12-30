import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const safeFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.mock("xyne-claw-shared/mcp/safe-fetch", async (importOriginal) => ({ ...(await importOriginal<object>()), safeFetch: (url: string, init?: RequestInit) => safeFetch(url, init) }));

const { sqlRefusal } = await import("./grafana.js");
const { runConnectorTool } = await import("./index.js");

const token = randomUUID();
const credentials = { url: "https://grafana.example.net", token };
const hide = (text: string) => text.replaceAll(token, "[hidden]");
const query = (sql: string) => runConnectorTool("grafana", "grafana-query-database", credentials, { datasourceUid: "d1", datasourceType: "mysql", sql }, hide);

beforeEach(() => void safeFetch.mockReset());

describe("the SQL a Grafana query may send", () => {
  it.each([
    "SELECT count(*) FROM channels",
    "with t as (select 1) select * from t;\n",
    "SELECT split_part(name, ';', 1), replace(name, 'a', 'b') FROM backup_jobs WHERE sp_id = 1 AND updated_at > now()",
    "SELECT * FROM pg_stat_activity",
    "SELECT 'a;b', 'merge', 'it''s an update; really' FROM t WHERE $__timeFilter(ts);",
    "SELECT 'delete' AS \"a b's\"",
    "SELECT phase2update, p99update FROM t",
    "SELECT 'merge', 'delete' FROM `events`",
    "SELECT 'https://example.org/merge', 'https://example.org/2024update' FROM t",
    "SELECT 'we\u2019re into analytics'",
    "SELECT '''merge''' FROM t",
    "SELECT * FROM t WHERE k = 'execute' AND p ~ '\\d+' -- all",
    "SELECT GROUP_CONCAT(name SEPARATOR \"; \"), x AS \"Errors; total\" FROM t",
    "SELECT 1; -- done",
    "-- count users\nSELECT count(*) FROM users",
    "SELECT GROUP_CONCAT(`name` SEPARATOR '; ') FROM `t`",
  ])("takes %j", (sql) => expect(sqlRefusal(sql)).toBeNull());

  it.each([
    "SELECT * INTO copy FROM users",
    "SELECT 1; VACUUM",
    "SELECT 1;/**/CALL refresh()",
    "SELECT 1 EXEC refresh",
    "SELECT 1INTO copy FROM users",
    "SELECT 1DELETE FROM users",
    "SELECT cron.schedule('* * * * *', 'DELETE FROM t')",
    "SELECT cron.schedule('* * * * *', 'TRUNCATE t')",
    "SELECT run_command_on_workers('DROP TABLE t')",
    "SELECT run('INSERT INTO t VALUES (1)')",
    "SELECT run('insert t (a, b) values (1, 2)')",
    "SELECT run('UPDATE t SET a = 1')",
    "SELECT run('ALTER TABLE t ADD b int')",
    "SELECT run('CREATE UNIQUE INDEX i ON t (a)')",
    "SELECT run('MERGE INTO t USING s ON 1 = 1')",
    "SELECT run('GRANT SELECT ON t TO bob')",
    "SELECT run('REVOKE admin FROM bob')",
    "SELECT run(\"COPY t TO 'file'\")",
    "SELECT run('CALL refresh()')",
    "SELECT run('DELETE/**/FROM t')",
    "SELECT * FROM ts_stat('select nextval(1)')",
    "SELECT \"nextval\" ('ids')",
    "WITH d AS (DELETE FROM `t` WHERE a = 'b' RETURNING *) SELECT * FROM d",
    "SELECT a FROM [t] WHERE b = 'c' DELETE t",
    "SELECT a INTO copy FROM [t] WHERE b = 'c'",
    "SELECT a FROM `t` WHERE b = 'c' INTO OUTFILE 'x'",
    "SELECT 1 /*!50000 INTO */ @a, 'b'",
    "SELECT 1; -- done\nDELETE FROM users",
    "SELECT 'a' INTO copy FROM users WHERE b = 'c'",
    "SELECT 'a'; CALL refresh('b')",
    "SELECT 'a\'; DELETE FROM users WHERE b = '",
    "SELECT E'a'; DELETE FROM users",
    "SELECT q'!it's!'; DELETE FROM users WHERE b = 'c'",
    "SELECT 1 -- it's\n; DELETE FROM users WHERE b = 'c'",
    "SELECT 1 /* ' */; DELETE FROM users /* ' */",
    "SELECT 1 # '\n; DELETE FROM users WHERE b = 'c'",
    "SELECT $$'$$; DELETE FROM users WHERE b = 'c'",
    "SELECT $a$'$a$; DELETE FROM users WHERE b = 'c'",
    "SELECT [a'b] FROM t; DELETE FROM users WHERE b = 'c'",
    "SELECT `a'b` FROM t; DELETE FROM users WHERE b = 'c'",
    "SELECT \"a'b\" FROM t; DELETE FROM users WHERE b = 'c'",
    "SELECT ''' ' '''; DELETE FROM users WHERE b = ''' ' '''",
    "SELECT \u2018it's\u2019; DELETE FROM users WHERE b = 'c'",
    "WITH m AS (MERGE USING x) SELECT 1",
    "SELECT nextval('ids')",
    'SELECT "setval"(\'ids\', 1)',
    "SELECT pg_terminate_backend(1)",
    "SELECT * FROM dblink_exec('x')",
    "SELECT ';-- '; VACUUM",
    "SELECT $$;--$$; VACUUM",
    "WITH d AS (UPDATE t SET/**/a=1 RETURNING *) SELECT 'x' FROM d",
    "SELECT * INTO t2/**/FROM t WHERE a = 'b'",
    "SELECT 'x' INTO -- c\nOUTFILE 'x'",
    "SELECT setval/**/('s', 1)",
    "-- a\nVACUUM",
    "DELETE FROM users",
    "CALL refresh()",
  ])("refuses %j, and sends nothing", async (sql) => {
    expect((await query(sql)).content).toMatch(/^Error: /);
    expect(safeFetch).not.toHaveBeenCalled();
  });
});

it("a refusal names what it found, and when a semicolon inside quotes counts", () => {
  expect(sqlRefusal("SELECT 1 INTO copy")).toBe('"INTO" is not allowed, inside quotes either: only statements that read are sent.');
  expect(sqlRefusal("SELECT run('drop  table t')")).toMatch(/^"drop {2}table t" is not allowed/);
  expect(sqlRefusal("SELECT 1; SELECT 2")).toBe("Send one statement: nothing may follow a semicolon.");
  expect(sqlRefusal("SELECT 'a;b' /* all */")).toMatch(/nothing may follow a semicolon.* one inside quotes counts too\.$/);
});

it("stays quick on a long statement", () => {
  const at = Date.now();
  for (const part of ["DELETE ", "UPDATE SET ", "INSERT a (", "GRANT a,", "COPY (", "' ", "1", "DROP a ", "/*", ";--", "MERGE a ", "''", "#", `dblink${"1".repeat(31)}`, `pg_create${"1".repeat(31)}`]) sqlRefusal(`SELECT ${part.repeat(200_000 / part.length)}`);
  expect(Date.now() - at).toBeLessThan(5_000);
});

describe("a failed Grafana query", () => {
  it("comes back as text without the token, one cut off included", async () => {
    safeFetch.mockResolvedValueOnce(new Response(`${"x".repeat(290)} ${token}`, { status: 502 }));
    const cut = (await query("SELECT 1")).content;
    expect(cut).toMatch(/^Error: Grafana returned 502: x+ \[hidden\]$/);

    safeFetch.mockRejectedValueOnce(new Error(`"Bearer ${token}" is an invalid header value`));
    expect((await query("SELECT 1")).content).toBe('Error: "Bearer [hidden]" is an invalid header value');
  });
});
