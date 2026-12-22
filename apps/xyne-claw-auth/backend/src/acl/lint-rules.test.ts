/**
 * The ACL lint rules (eslint-rules/acl.mjs): what each refuses and allows, and that every file
 * eslint.config.mjs excuses from one still needs it, so those lists can only shrink.
 */
import { readFileSync } from "node:fs";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";

const load = async <T>(path: string): Promise<T> => ((await import(new URL(path, import.meta.url).href)) as { default: T }).default;
type Config = { files?: string[]; rules?: Record<string, unknown> };
const acl = await load<import("eslint").ESLint.Plugin>("../../eslint-rules/acl.mjs");
const config = await load<Config[]>("../../eslint.config.mjs");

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
  ])("refuses %s with no filter", (_name, code) => expect(refused("raw-sql-needs-scope", code)).toBe(true));

  it.each([
    ["the ACL's filter", `db.${raw("query")}\`SELECT * FROM agent_runs WHERE \${rawScope("AgentRun")}\``],
    ["the metrics' filter", 'Prisma.sql`SELECT 1 FROM "agent_runs" r WHERE ${windowPredicate(w)}`'],
    ["a table with no rule", `db.${raw("query")}\`SELECT * FROM skills\``],
    ["text that isn't SQL", 'log.info("batches from agent_runs")'],
  ])("allows %s", (_name, code) => expect(refused("raw-sql-needs-scope", code)).toBe(false));
});

it.each([
  ["no-prisma-client", "new PrismaClient()", "prisma.agent.findMany()"],
  ["no-raw-sql", `prisma.${raw("query")}\`SELECT 1\``, "prisma.agent.findMany()"],
  ["no-raw-sql", `prisma["${raw("execute")}Unsafe"]("x")`, "Prisma.sql`SELECT 1`"],
  ["no-identity-header-write", 'req.headers["x-user-id"] = id', 'const id = req.headers["x-user-id"]'],
  ["no-identity-header-write", 'delete req.headers["x-spaces-user-id"]', 'delete req.headers["cookie"]'],
  ["no-service-principal", 'runAs(servicePrincipal("scheduler"), work)', "runAs(person, work)"],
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

it("excuses files from a rule by name, never by pattern", () => {
  expect(excused.length).toBeGreaterThan(0);
  expect(excused.filter(([, file]) => file.includes("*"))).toEqual([]);
});

it.each(excused)("%s: %s still needs its exception", (rule, file) => {
  expect(refused(rule, readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"))).toBe(true);
});
