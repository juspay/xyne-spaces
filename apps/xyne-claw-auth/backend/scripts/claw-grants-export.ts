/**
 * The data plane's grants of others' connections (xyne-claw-encryption plane/grants.rs) for what
 * claw-auth's agents use today, as SQL for ops to read and apply as the data plane's schema owner
 * (deploy/sql/claw_data_plane.sql). It changes nothing itself. Without a grant, an agent's tool call
 * with an agent it calls', a subagent's or the org's connection is refused.
 *
 * A grant there is already stays (ON CONFLICT DO NOTHING); one an org admin removed since isn't
 * brought back unless this is run again.
 *
 * Usage: npx tsx --env-file=.env scripts/claw-grants-export.ts claw-grants.sql
 * (written to that file: claw-auth's logger writes to standard output.)
 * Run it before deploying a data plane that checks grants.
 */
import { writeFileSync } from "node:fs";
import { prisma } from "../src/db.js";
import { proposedGrants } from "../src/lib/agent-grants.js";

const sql = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function main(): Promise<void> {
  const file = process.argv[2];
  if (!file) throw new Error("usage: claw-grants-export.ts <out.sql>");
  const out = ["BEGIN;"];
  const agents = await prisma.agent.findMany({ select: { id: true, orgId: true, config: true }, orderBy: { id: "asc" } });
  for (const orgId of [...new Set(agents.map((a) => a.orgId))].sort()) {
    const proposed = await proposedGrants(orgId, agents.filter((a) => a.orgId === orgId));
    for (const [agent, grants] of proposed) {
      for (const g of grants) {
        out.push(
          `INSERT INTO claw_data_plane.agent_grants (org, agent, server, credential, approved_by) VALUES (${sql(orgId)}, ${sql(agent)}, ${sql(g.server)}, ${sql(g.credential)}, 'import')` +
            ` ON CONFLICT DO NOTHING;`,
        );
      }
    }
  }
  out.push("COMMIT;");
  writeFileSync(file, `${out.join("\n")}\n`);
  process.stderr.write(`wrote ${file}\n`);
}

main()
  .catch((err: unknown) => {
    process.stderr.write(`claw-grants-export failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
