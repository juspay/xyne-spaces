/**
 * G4 B1: move every agent text still held in plain to the data plane (lib/data-plane.ts
 * ensureText: texts/import with its history, then the markers compare-and-set in place).
 * Idempotent: a column that holds a marker or nothing is skipped, and the import answers an
 * existing slot with its text. A row changed meanwhile is reported and left for the next run.
 * No access rule is bypassed (acl/backstop.ts): a person's rows are read and imported as that
 * person, an org's as one of its people. The data plane needs CLAW_DATA_PLANE_TEXT_IMPORT=1
 * while it runs.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/g4-backfill-texts.ts --dry-run
 *   npx tsx --env-file=.env scripts/g4-backfill-texts.ts [--batch 200] [--resume <table>]
 * In a pod: node --import tsx/esm scripts/g4-backfill-texts.ts, with the same options, behind the boot
 * script that gives the service its keys, if the deployment has one.
 */

import { isTextMarker } from "xyne-claw-shared/text-refs";
import { prisma } from "../src/db.js";
import { userPrincipal } from "../src/acl/identity.js";
import { runAs } from "../src/acl/principal.js";
import { ensureText, type TextKind, type TextRows } from "../src/lib/data-plane.js";
import { errMsg } from "../src/lib/errors.js";
import { AGENT_RUN_USER } from "../src/lib/agent-owned-run.js";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = args.includes("--dry-run");
const batch = Math.max(1, Number(flag("--batch") ?? 200) || 200);
const resumeTable = flag("--resume");

/** A value a column holds in plain: not empty, not a marker (a Json column: anything but a marker or null). */
const plain = (v: unknown) => v !== null && v !== undefined && v !== "" && !isTextMarker(v);

type Item = { kind: TextKind; row: TextRows[TextKind] };
/** The person a page is read as (canonical claw id). */
type Person = { id: string; orgId: string };
/** `as`: whose rows the table holds. "person": each person's own; "org": an org's, read as one of its people. */
type Table = { name: string; as: "org" | "person"; page: (cursor: string | undefined, me: Person) => Promise<Array<{ id: string; items: Item[] }>> };
const page = { take: batch, orderBy: { id: "asc" as const } };
const after = (cursor: string | undefined) => (cursor ? { skip: 1, cursor: { id: cursor } } : {});
const item = <K extends TextKind>(kind: K, row: TextRows[K]): Item => ({ kind, row });

const agentIds = new Map<string, string | null>();
async function agentIdOf(orgId: string, slug: string): Promise<string | null> {
  const key = `${orgId}:${slug}`;
  if (!agentIds.has(key)) agentIds.set(key, (await prisma.agent.findUnique({ where: { orgId_slug: { orgId, slug } }, select: { id: true } }))?.id ?? null);
  return agentIds.get(key)!;
}

const TABLES: Table[] = [
  {
    // The prompt's import brings its versions and notes along; an empty prompt's plain history goes too.
    name: "agents",
    as: "org",
    page: async (c) =>
      (await prisma.agent.findMany({ ...page, ...after(c), select: { id: true, orgId: true, systemPrompt: true, promptVersions: { select: { systemPrompt: true } } } })).map((r) => ({
        id: r.id,
        items: plain(r.systemPrompt) || (!r.systemPrompt && r.promptVersions.some((v) => plain(v.systemPrompt))) ? [item("agent-prompt", { orgId: r.orgId, agentId: r.id })] : [],
      })),
  },
  {
    name: "subagent_definitions",
    as: "org",
    page: async (c) =>
      (await prisma.subagentDefinition.findMany({ ...page, ...after(c), select: { id: true, orgId: true, systemPrompt: true, samples: true, evalReport: true } })).map((r) => ({
        id: r.id,
        items: r.orgId
          ? [
              ...(plain(r.systemPrompt) ? [item("subagent-prompt", { orgId: r.orgId, subagentId: r.id })] : []),
              ...(plain(r.samples) ? [item("subagent-samples", { orgId: r.orgId, subagentId: r.id })] : []),
              ...(plain(r.evalReport) ? [item("subagent-eval", { orgId: r.orgId, subagentId: r.id })] : []),
            ]
          : [],
      })),
  },
  {
    name: "skills",
    as: "org",
    page: async (c) =>
      (await prisma.skill.findMany({ ...page, ...after(c), select: { id: true, orgId: true, content: true, files: { select: { relativePath: true, content: true } } } })).map((r) => ({
        id: r.id,
        items: r.orgId
          ? [
              ...(plain(r.content) ? [item("skill-body", { orgId: r.orgId, skillId: r.id })] : []),
              ...r.files.filter((f) => plain(f.content)).map((f) => item("skill-file", { orgId: r.orgId!, skillId: r.id, relativePath: f.relativePath })),
            ]
          : [],
      })),
  },
  {
    name: "user_agent_instructions",
    as: "person",
    page: async (c) =>
      Promise.all(
        (await prisma.userAgentInstruction.findMany({ ...page, ...after(c), select: { id: true, orgId: true, userId: true, agentSlug: true, instructions: true } })).map(async (r) => ({
          id: r.id,
          items: plain(r.instructions) ? [item("user-instructions", { orgId: r.orgId, userId: r.userId, agentSlug: r.agentSlug, agentId: await agentIdOf(r.orgId, r.agentSlug) })] : [],
        })),
      ),
  },
  {
    // A project saved under the person's Spaces id is theirs too: its text is owned by their claw id, as a save makes it.
    name: "chat_projects",
    as: "person",
    page: async (c, me) =>
      (await prisma.chatProject.findMany({ ...page, ...after(c), select: { id: true, orgId: true, instructions: true } })).map((r) => ({
        id: r.id,
        items: plain(r.instructions) ? [item("project-instructions", { orgId: r.orgId, projectId: r.id, ownerUserId: me.id })] : [],
      })),
  },
  {
    name: "agent_memory_files",
    as: "org",
    page: async (c) =>
      Promise.all(
        (await prisma.agentMemoryFile.findMany({ ...page, ...after(c), select: { id: true, orgId: true, agentSlug: true, userId: true, name: true, content: true } })).map(async (r) => ({
          id: r.id,
          items: plain(r.content)
            ? [item("memory-file", { orgId: r.orgId, agentSlug: r.agentSlug, userId: r.userId, name: r.name, ...(r.userId ? {} : { agentId: await agentIdOf(r.orgId, r.agentSlug) }) })]
            : [],
        })),
      ),
  },
  {
    // Either text's import brings both, with the snapshots; empty texts' plain snapshots go too.
    name: "loop_command_definitions",
    as: "org",
    page: async (c) => {
      const rows = await prisma.loopCommandDefinition.findMany({ ...page, ...after(c), select: { id: true, orgId: true, instruction: true, judgeQuestion: true } });
      const snaps = await prisma.loopCommandVersion.findMany({ where: { commandId: { in: rows.map((r) => r.id) } }, select: { commandId: true, snapshot: true } });
      const plainSnap = new Set(snaps.filter((s) => ["instruction", "judgeQuestion"].some((k) => typeof (s.snapshot as Record<string, unknown> | null)?.[k] === "string" && plain((s.snapshot as Record<string, unknown>)[k]))).map((s) => s.commandId));
      return rows.map((r) => ({
        id: r.id,
        items: plain(r.instruction) || plain(r.judgeQuestion) || (!r.instruction && !r.judgeQuestion && plainSnap.has(r.id)) ? [item("loop-instruction", { orgId: r.orgId, commandId: r.id })] : [],
      }));
    },
  },
  {
    // A job of the agent's own run has no person to own its text: the data plane refuses it, so it stays plain (delete it).
    name: "scheduled_jobs",
    as: "person",
    page: async (c) =>
      (await prisma.scheduledJob.findMany({ ...page, ...after(c), select: { id: true, orgId: true, userId: true, task: true, context: true, label: true } })).map((r) => {
        const row = { orgId: r.orgId, jobId: r.id, userId: r.userId };
        return {
          id: r.id,
          items: r.userId === AGENT_RUN_USER
            ? []
            : [
                ...(plain(r.task) ? [item("schedule-task", row)] : []),
                ...(plain(r.context) ? [item("schedule-context", row)] : []),
                ...(plain(r.label) ? [item("schedule-label", row)] : []),
              ],
        };
      }),
  },
  {
    // A drafted agent's spec JSON: only its systemPrompt is a text (loadDraft skips the rest).
    name: "agent_requests",
    as: "org",
    page: async (c) =>
      (await prisma.agentRequest.findMany({ ...page, ...after(c), select: { id: true, orgId: true, requesterId: true, proposedContent: true } })).map((r) => ({
        id: r.id,
        items: r.proposedContent?.includes('"systemPrompt"') ? [item("draft", { orgId: r.orgId, requestId: r.id, requesterId: r.requesterId })] : [],
      })),
  },
];

/** Who a table is read as: one person of each org, or every person. */
async function readers(as: Table["as"]): Promise<Person[]> {
  const people = await prisma.user.findMany({ select: { id: true, orgId: true }, orderBy: { id: "asc" } });
  return as === "person" ? people : [...new Map(people.map((p) => [p.orgId, p])).values()];
}

async function main(): Promise<void> {
  const start = resumeTable ? TABLES.findIndex((t) => t.name === resumeTable) : 0;
  if (start < 0) throw new Error(`--resume: no table ${resumeTable} (one of ${TABLES.map((t) => t.name).join(", ")})`);
  let left = 0;
  for (const table of TABLES.slice(start)) {
    const counts = { rows: 0, texts: 0, imported: 0, failed: 0 };
    const sweep = async (me: Person): Promise<void> => {
      for (let cursor: string | undefined; ; ) {
        const rows = await table.page(cursor, me);
        if (!rows.length) break;
        for (const r of rows) {
          counts.rows++;
          for (const it of r.items) {
            counts.texts++;
            if (dryRun) continue;
            try {
              await ensureText(it.kind, it.row);
              counts.imported++;
            } catch (err) {
              counts.failed++;
              console.warn(`[g4-backfill-texts] ${table.name}:${r.id} ${it.kind}: ${errMsg(err)} (resume with --resume ${table.name})`);
            }
          }
        }
        cursor = rows[rows.length - 1]!.id;
      }
    };
    for (const me of await readers(table.as)) {
      await runAs(await userPrincipal(me.id, me.orgId), () => sweep(me));
    }
    left += dryRun ? counts.texts : counts.failed;
    console.log(`[g4-backfill-texts] ${table.name} rows=${counts.rows} plainTexts=${counts.texts}${dryRun ? " (dry run)" : ` imported=${counts.imported} failed=${counts.failed}`}`);
  }
  process.exitCode = left === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(`[g4-backfill-texts] ${errMsg(err)}`);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
