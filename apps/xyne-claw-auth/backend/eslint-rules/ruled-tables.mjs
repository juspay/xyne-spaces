/**
 * The database tables with a rule (src/acl/models/*), as table name → model, for raw-sql-needs-scope.
 * Read from the source: the rule files are TypeScript, which ESLint's config can't import.
 * src/acl/lint-rules.test.ts checks the result against the rules enforced (MODEL_RULES).
 */
import { readdirSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
let tables;

export function ruledTables() {
  if (tables) return tables;
  const schema = readFileSync(new URL("prisma/schema.prisma", root), "utf8");
  const tableOf = new Map();
  for (const [, model, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    tableOf.set(model, /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? model);
  }
  const dir = new URL("src/acl/models/", root);
  const found = new Map();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    for (const [, model] of readFileSync(new URL(file, dir), "utf8").matchAll(/^ {2}"?([A-Z]\w+)"?:/gm)) {
      const table = tableOf.get(model);
      if (!table) throw new Error(`eslint acl: ${file} has a rule for ${model}, which the Prisma schema doesn't have`);
      found.set(table, model);
    }
  }
  if (!found.size) throw new Error("eslint acl: no rules found in src/acl/models");
  return (tables = found);
}
