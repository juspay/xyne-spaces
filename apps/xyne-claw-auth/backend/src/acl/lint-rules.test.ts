/**
 * The ACL lint rules (eslint-rules/acl.mjs): what each refuses and allows, that they are on for
 * every file but the ones eslint.config.mjs excuses, and that each excused file still needs it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import { ESLint, Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import { MODEL_RULES } from "./models.js";

const load = async <T>(path: string): Promise<T> => ((await import(new URL(path, import.meta.url).href)) as { default: T }).default;
type Config = { files?: string[]; rules?: Record<string, unknown> };
const acl = await load<import("eslint").ESLint.Plugin>("../../eslint-rules/acl.mjs");
const config = await load<Config[]>("../../eslint.config.mjs");
const { ruledTables } = (await import(new URL("../../eslint-rules/ruled-tables.mjs", import.meta.url).href)) as { ruledTables(): Map<string, string> };

function refused(rule: string, code: string): boolean {
  const found = new Linter().verify(code, [{ files: ["**/*.ts"], languageOptions: { parser: tseslint.parser as Linter.Parser }, plugins: { acl }, rules: { [`acl/${rule}`]: "error" } }], "x.ts");
  const broken = found.find((m) => m.fatal);
  if (broken) throw new Error(broken.message);
  return found.some((m) => m.ruleId === `acl/${rule}`);
}

/** The Prisma client's raw methods, for samples the linter reads and nothing runs. */
const raw = (verb: "query" | "execute") => `$${verb}Raw`;

describe("raw-sql-needs-scope", () => {
  it.each([
    ["a tagged query", `db.${raw("query")}\`SELECT * FROM agent_runs WHERE "orgId" = \${org}\``],
    ["a quoted table", `db.${raw("query")}\`SELECT 1 FROM "chat_messages"\``],
    ["a write", `db.${raw("execute")}\`UPDATE agent_runs SET status = 'x'\``],
    ["a joined table", "Prisma.sql`SELECT 1 FROM agents a JOIN agent_runs r ON true`"],
    ["a table's name on its own", 'Prisma.sql`"agent_runs" r`'],
    ["a plain string", `db.${raw("query")}Unsafe("SELECT * FROM agent_runs")`],
    ["Prisma.raw", 'Prisma.raw("FROM agent_runs")'],
    ["a table after a comma", "Prisma.sql`SELECT 1 FROM agents a, agent_runs r`"],
    ["a schema-qualified table", "Prisma.sql`SELECT 1 FROM public.agent_runs`"],
    ["capitals", "Prisma.sql`SELECT 1 FROM AGENT_RUNS`"],
    ["an insert", "Prisma.sql`INSERT INTO agent_runs (id) VALUES (1)`"],
    ["SQL in a const", `const q = "SELECT * FROM agent_runs"; db.${raw("query")}Unsafe(q)`],
    ["SQL joined with +", 'Prisma.raw("SELECT * " + "FROM agent_runs")'],
    ["a template passed as a string", `db.${raw("query")}Unsafe(\`SELECT * FROM agent_runs WHERE id = \${id}\`)`],
    ["a filter for another table", 'Prisma.sql`SELECT 1 FROM agent_runs r JOIN chat_messages m ON true WHERE ${rawScope("AgentRun", "r")}`'],
    ["a run joined by its id", 'Prisma.sql`SELECT 1 FROM agent_runs r WHERE s."runId" = r.id`'],
    ["run stats joined by run id", 'Prisma.sql`LEFT JOIN "agent_run_stats" xs ON xs."runId" = x.id`'],
    ["tool stats", "Prisma.sql`SELECT 1 FROM agent_run_tool_stats`"],
    ["LLM usage", "Prisma.sql`SELECT 1 FROM llm_call_usage u`"],
    ["the metrics' filter on a table it doesn't cover", "Prisma.sql`SELECT 1 FROM chat_messages WHERE ${windowPredicate(w)}`"],
  ])("refuses %s with no filter", (_name, code) => expect(refused("raw-sql-needs-scope", code)).toBe(true));

  it.each([
    ["the ACL's filter", `db.${raw("query")}\`SELECT * FROM agent_runs WHERE \${rawScope("AgentRun")}\``],
    ["the metrics' filter", 'Prisma.sql`SELECT 1 FROM "agent_runs" r WHERE ${windowPredicate(w)}`'],
    ["the metrics' stats filter", 'Prisma.sql`SELECT 1 FROM "agent_runs" r WHERE ${statsWindowPredicate(w)}`'],
    ["the sessions list's filters", "Prisma.sql`SELECT 1 FROM agent_runs WHERE ${sessionFilter(w, q)} AND id IN (SELECT id FROM ${filteredSource(w, q)})`"],
    ["the recall filter", "Prisma.sql`SELECT 1 FROM memory_recall_hits h WHERE ${recallScope(w, \"h\")}`"],
    ["a filter for each table", 'Prisma.sql`SELECT 1 FROM agent_runs r, chat_messages m WHERE ${rawScope("AgentRun", "r")} AND ${rawScope("ChatMessage", "m")}`'],
    ["a stats row joined with its own filter", 'Prisma.sql`LEFT JOIN "agent_run_stats" xs ON xs."runId" = x.id AND ${rawScope("AgentRunStats", "xs")}`'],
    ["the usage filters", "Prisma.sql`SELECT 1 FROM llm_call_usage u WHERE ${usageScope(q)} OR ${filterSql(q)}`"],
    ["a table with no rule", `db.${raw("query")}\`SELECT * FROM organizations\``],
    ["a column named like a table", `db.${raw("query")}\`SELECT COUNT(*) AS "agents" FROM organizations\``],
    ["text that isn't SQL", 'log.info("batches from agent_runs")'],
  ])("allows %s", (_name, code) => expect(refused("raw-sql-needs-scope", code)).toBe(false));
});

it.each([
  ["no-prisma-client", "new PrismaClient()", "prisma.agent.findMany()"],
  ["no-prisma-client", 'import { PrismaClient as Db } from "@prisma/client"', 'import type { PrismaClient } from "@prisma/client"'],
  ["no-prisma-client", "new P.PrismaClient()", 'import { Prisma } from "@prisma/client"'],
  ["no-raw-sql", `prisma.${raw("query")}\`SELECT 1\``, "prisma.agent.findMany()"],
  ["no-raw-sql", "runAnalytics(Prisma.sql`SELECT 1`)", "fetchSentiment(w)"],
  ["no-raw-sql", `prisma["${raw("execute")}Unsafe"]("x")`, "Prisma.sql`SELECT 1`"],
  ["no-identity-header-write", 'req.headers["x-user-id"] = id', 'const id = req.headers["x-user-id"]'],
  ["no-identity-header-write", 'delete req.headers["x-spaces-user-id"]', 'delete req.headers["cookie"]'],
  ["no-identity-header-write", 'req.headers["x-org-id"] = req.body.orgId', 'req.headers["x-workspace-id"] = id'],
  ["no-identity-header-write", '(req.headers as any)["x-user-role"] = "ADMIN"', '(req.headers as any)["accept"] = "x"'],
  ["no-identity-header-write", 'delete req.headers?.["x-user-id"]', 'const { headers } = req'],
  ["no-identity-header-write", 'const H = "x-user-id"; req.headers[H] = id', 'const H = "accept"; req.headers[H] = id'],
  ["no-identity-header-write", 'Object.assign(req.headers, { "x-user-id": id })', "Object.assign(out, req.headers)"],
  ["no-identity-header-write", "req.headers = { ...req.headers, ...extra }", "const h = { ...req.headers }"],
  ["no-service-principal", 'runAs(servicePrincipal("scheduler"), work)', "runAs(person, work)"],
  ["no-service-principal", 'import { servicePrincipal as sp } from "./identity.js"', 'import { userPrincipal } from "./identity.js"'],
  ["no-service-principal", 'identity.servicePrincipal("scheduler")', "identity.userPrincipal(id)"],
  ["no-service-principal", 'const p = { kind: "service" as const, name }', 'log.info({ kind: "service", label })'],
  ["no-service-principal", 'enterAs(req, { kind: "service", name }, next)', 'enterAs(req, { kind: "user", userId }, next)'],
])("%s refuses `%s`", (rule, bad, good) => {
  expect(refused(rule, bad)).toBe(true);
  expect(refused(rule, good)).toBe(false);
});

const excused = config.flatMap((block) =>
  Object.entries(block.rules ?? {})
    .filter(([rule, level]) => rule.startsWith("acl/") && level === "off")
    .flatMap(([rule]) => (block.files ?? []).map((file) => [rule.slice("acl/".length), file] as const)),
);

it("every rule is on for every source file, but the ones excused by name", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const eslint = new ESLint({ cwd: root });
  const rules = ["no-prisma-client", "no-raw-sql", "raw-sql-needs-scope", "no-identity-header-write", "no-service-principal"];
  const files = readdirSync(`${root}src`, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.[mc]?ts$/.test(f) && !/\.(test|spec|testkit)\.ts$/.test(f) && !f.includes("__tests__"))
    .map((f) => `src/${f.replaceAll("\\", "/")}`);
  const off: string[] = [];
  for (const file of files) {
    const found = (await eslint.calculateConfigForFile(`${root}${file}`)) as { rules?: Record<string, [number]>; linterOptions?: { noInlineConfig?: boolean } } | undefined;
    if (!found?.linterOptions?.noInlineConfig) off.push(`inline comments: ${file}`);
    for (const rule of rules) if (found?.rules?.[`acl/${rule}`]?.[0] !== 2) off.push(`${rule}: ${file}`);
  }
  expect(files.length).toBeGreaterThan(300);
  expect(off.sort()).toEqual(excused.map(([rule, file]) => `${rule}: ${file}`).sort());
}, 60_000);

it("knows every table with a rule", () => {
  const tableOf = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m.dbName ?? m.name]));
  expect([...ruledTables()].sort()).toEqual(Object.keys(MODEL_RULES).map((model) => [tableOf.get(model), model]).sort());
});

it.each(excused)("%s: %s still needs its exception", (rule, file) => {
  expect(refused(rule, readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"))).toBe(true);
});
