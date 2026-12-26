import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const prismaDir = new URL("../../prisma/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, prismaDir), "utf8").replace(/--.*$/gm, "");
const names = (sql: string, re: RegExp) => [...sql.matchAll(re)].map((m) => m[1]!);
const PARTIAL_INDEX = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"[^;]*?\bWHERE\b[^;]*;/gi;

describe("prisma/baseline", () => {
  it("holds every partial index of the migrations it records that no migration drops", () => {
    const live = new Set<string>();
    const recorded = read("baseline/migrations.txt").split("\n");
    for (const migration of readdirSync(new URL("migrations/", prismaDir)).filter((f) => /^\d+_/.test(f)).sort()) {
      const sql = read(`migrations/${migration}/migration.sql`);
      for (const name of names(sql, /DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?"(\w+)"/gi)) live.delete(name);
      if (recorded.includes(migration)) for (const name of names(sql, PARTIAL_INDEX)) live.add(name);
    }
    expect(live).toContain("agent_requests_pending_skill_update_uniq");
    const baseline = names(read("baseline/schema.sql") + read("baseline/extras.sql"), /INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"/gi);
    expect([...live].filter((name) => !baseline.includes(name))).toEqual([]);
  });
});
