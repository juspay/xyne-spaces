/**
 * G4 B2: bring the run history to markers, for the run-text guard (db.ts RUN_TEXT_COLUMNS).
 * Scalar texts and each parts[].text are sealed for the row's owner (sealHeld "backfill"), a
 * card-less tool call keeps only its metadata, pending actions and attached-context labels go,
 * saved cards and a brief's data are sealed whole, and an error becomes its class. A pending
 * skill proposal still in plain is closed and its text dropped. Each row is rewritten only if
 * it still holds what was read; a row changed meanwhile, or still running, is reported and left
 * for the next run. A column's rule is the guard's own (storedValueOk), so `--dry-run`, which
 * counts what a run would change, is the Postgres scan: it must reach 0 on a converted database
 * (the agent texts' scan is g4-backfill-texts.ts --dry-run).
 *
 * No access rule is bypassed (acl/backstop.ts): a person's rows are read and written as that
 * person, an agent's own as the agent, an org's as one of its people.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/g4-backfill-run-text.ts --dry-run
 *   npx tsx --env-file=.env scripts/g4-backfill-run-text.ts [--batch 100] [--resume <table>]
 * In a pod: node --import tsx/esm scripts/g4-backfill-run-text.ts, with the same options, behind the boot
 * script that gives the service its keys, if the deployment has one.
 */

import { Prisma } from "@prisma/client";
import { prisma, asSealedImport, storedValueOk } from "../src/db.js";
import { agentPrincipal, userPrincipal } from "../src/acl/identity.js";
import { runAs, type Principal } from "../src/acl/principal.js";
import { ensureText, heldOwnerOfRun, sealHeld, type HeldOwner } from "../src/lib/data-plane.js";
import { artifactAgentSlugs } from "../src/lib/conversation-artifacts.js";
import { errMsg } from "../src/lib/errors.js";
import { isLocalFolderContextItem, PLAIN_CONTEXT_KEYS } from "../src/lib/local-folder-context.js";
import { invocationsMetadataOnly } from "../src/lib/metric-sessions.js";
import { runErrorClass } from "../src/lib/run-error-class.js";
import { flowTokenIds, isAgentCardFlow, withoutDraftPrompt } from "../src/lib/transit.js";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = args.includes("--dry-run");
const batch = Math.max(1, Number(flag("--batch") ?? 100) || 100);
const resumeTable = flag("--resume");

type Row = Record<string, any>;

/** What one row needs: its columns' new values, and the texts to seal first (each sets its value once sealed). */
class Plan {
  data: Row = {};
  /** The columns' current values the rewrite compares against. */
  cas: Row = {};
  cols = new Set<string>();
  texts: Array<{ text: string; set: (marker: string) => void }> = [];
  /** A column that holds a stored text (`⟦text⟧`), imported into its row by the data plane's own rules. */
  store?: () => Promise<unknown>;
  constructor(readonly model: string, readonly row: Row) {}

  bad(col: string, v: unknown = this.row[col]): boolean {
    const bad = !storedValueOk(this.model, col, v);
    if (bad) this.cols.add(col);
    return bad;
  }
  seal(text: string, set: (marker: string) => void): void {
    this.texts.push({ text, set });
  }
  /** A text column: sealed. */
  text(col: string): void {
    if (this.bad(col)) {
      this.cas[col] = this.row[col];
      this.seal(String(this.row[col]), (m) => (this.data[col] = m));
    }
  }
  /** An error column: its class. */
  errorClass(col: string): void {
    if (this.bad(col)) {
      this.cas[col] = this.row[col];
      this.data[col] = runErrorClass(String(this.row[col]));
    }
  }
  /** A JSON column: replaced by `make()`. */
  fix(col: string, make: () => unknown): void {
    if (this.bad(col)) this.data[col] = make();
  }
}

interface Table {
  name: string;
  model: string;
  /** Whose rows the table holds: each person's, an agent's own (user "agent"), or an org's, read as one of its people. */
  as: Array<"person" | "agent" | "org">;
  select: string[];
  /** A table's own filter for the person reading (their ids), if its access rule doesn't narrow to them. */
  where?: (ids: string[]) => Row;
  /** The row's own key; the id by default. */
  key?: string[];
  /** Whose text the row's texts are sealed for; absent when it has none to seal. */
  owner?: (r: Row, who: Who) => Promise<HeldOwner>;
  /** Running rows are left: their writers hold the session lock. */
  running?: true;
  plan: (p: Plan, r: Row) => void | Promise<void>;
}

const rowOwner = (r: Row) => heldOwnerOfRun(r as Parameters<typeof heldOwnerOfRun>[0]);
/** The conversation of the run `sessionId` names, for a row that holds only the session. */
const runConversation = async (sessionId: string | null) =>
  sessionId ? ((await prisma.agentRun.findFirst({ where: { sessionId }, select: { conversationId: true } }))?.conversationId ?? null) : null;

const TABLES: Table[] = [
  {
    name: "agent_runs",
    model: "agentRun",
    as: ["person", "agent"],
    select: ["id", "orgId", "userId", "agentSlug", "conversationId", "status", "task", "result", "reasoning", "ratingComment", "error", "lastRetryReason", "toolInvocations"],
    owner: rowOwner,
    running: true,
    plan: (p, r) => {
      for (const c of ["task", "result", "reasoning"]) p.text(c);
      if (p.bad("ratingComment")) {
        p.store = async () => {
          const { orgId, userId, agentId } = await rowOwner(r);
          if (!agentId) throw new Error("the rated run's agent is gone");
          await ensureText("rating-comment", { orgId, agentId, userId, runId: r["id"] });
        };
      }
      for (const c of ["error", "lastRetryReason"]) p.errorClass(c);
      p.fix("toolInvocations", () => invocationsMetadataOnly(r["toolInvocations"]) ?? Prisma.DbNull);
    },
  },
  {
    name: "chat_messages",
    model: "chatMessage",
    as: ["person", "agent"],
    select: ["id", "orgId", "userId", "agentSlug", "conversationId", "status", "content", "reasoning", "parts", "pendingActions", "uiFlows", "attachedContext"],
    owner: rowOwner,
    running: true,
    plan: (p, r) => {
      p.text("content");
      p.text("reasoning");
      if (p.bad("parts")) {
        const parts = structuredClone(r["parts"]) as Row[];
        for (const part of parts) if (typeof part?.["text"] === "string" && !storedValueOk("ChatMessage", "content", part["text"])) p.seal(part["text"], (m) => (part["text"] = m));
        p.data["parts"] = parts;
      }
      p.fix("pendingActions", () => Prisma.DbNull);
      if (p.bad("uiFlows")) {
        const flows = (r["uiFlows"] as Row[]).filter((f) => typeof f?.["screenId"] === "string");
        for (const [i, f] of flows.entries()) {
          if (isAgentCardFlow(f["screenId"])) flows[i] = withoutDraftPrompt(f);
          else if (!f["sealedJson"]) p.seal(JSON.stringify(f), (m) => (flows[i] = { screenId: f["screenId"], ...(flowTokenIds(f) && { data: flowTokenIds(f) }), sealedJson: m }));
        }
        p.data["uiFlows"] = flows;
      }
      p.fix("attachedContext", () =>
        (r["attachedContext"] as Row[]).map((item) => (isLocalFolderContextItem(item) ? item : Object.fromEntries(Object.entries(item ?? {}).filter(([k]) => PLAIN_CONTEXT_KEYS.has(k))))),
      );
    },
  },
  {
    name: "chat_conversation_meta",
    model: "chatConversationMeta",
    as: ["person", "agent"],
    select: ["conversationId", "userId", "agentSlug", "orgId", "title"],
    key: ["conversationId", "userId", "agentSlug"],
    owner: rowOwner,
    plan: (p) => p.text("title"),
  },
  {
    // A job's runs are read as the job's person; a job of the agent's own run has no person (it stays, and shows in the scan of the texts).
    name: "scheduled_job_runs",
    model: "scheduledJobRun",
    as: ["person"],
    select: ["id", "sessionId", "result", "error", "scheduledJob.orgId", "scheduledJob.userId", "scheduledJob.agentSlug"],
    where: (ids) => ({ scheduledJob: { userId: { in: ids } } }),
    owner: async (r) => heldOwnerOfRun({ ...r["scheduledJob"], conversationId: await runConversation(r["sessionId"]) }),
    plan: (p) => {
      p.text("result");
      p.errorClass("error");
    },
  },
  {
    name: "generated_contents",
    model: "generatedContent",
    as: ["person"],
    select: ["id", "orgId", "userId", "agentSlug", "sessionId", "content", "data"],
    owner: async (r) => heldOwnerOfRun({ ...r, agentSlug: r["agentSlug"] ?? "", conversationId: await runConversation(r["sessionId"]) } as Parameters<typeof heldOwnerOfRun>[0]),
    plan: (p, r) => {
      p.text("content");
      if (p.bad("data")) p.seal(JSON.stringify(r["data"]), (m) => (p.data["data"] = { sealedJson: m }));
    },
  },
  {
    name: "artifact_app_agent_runs",
    model: "artifactAppAgentRun",
    as: ["person"],
    select: ["id", "orgId", "userId", "agentSlug", "conversationId", "prompt", "error"],
    owner: rowOwner,
    plan: (p) => {
      p.text("prompt");
      p.errorClass("error");
    },
  },
  {
    // The row names no agent: its texts are sealed for the person and the conversation.
    name: "twin_response_feedback",
    model: "twinResponseFeedback",
    as: ["person"],
    select: ["id", "userId", "conversationId", "incomingTask", "draftMessage", "finalMessage"],
    where: (ids) => ({ userId: { in: ids } }),
    owner: async (r, who) => ({ orgId: who.orgId, userId: r["userId"], conversationId: r["conversationId"] }),
    plan: (p) => {
      for (const c of ["incomingTask", "draftMessage", "finalMessage"]) p.text(c);
    },
  },
  {
    // Sealed for the author, the artifact's agent and the conversation; an artifact with no agent is sealed without one.
    name: "artifact_comments",
    model: "artifactComment",
    as: ["person"],
    select: ["id", "orgId", "userId", "conversationId", "artifactId", "body", "anchor"],
    where: (ids) => ({ userId: { in: ids } }),
    owner: async (r) => {
      const artifact = await prisma.conversationArtifact.findUnique({ where: { id: r["artifactId"] }, select: { id: true, runId: true, conversationId: true } });
      const agentSlug = artifact ? (await artifactAgentSlugs([artifact])).get(artifact.id) : undefined;
      return agentSlug ? heldOwnerOfRun({ ...(r as { orgId: string; userId: string; conversationId: string }), agentSlug }) : { orgId: r["orgId"], userId: r["userId"], conversationId: r["conversationId"] };
    },
    plan: (p, r) => {
      p.text("body");
      if (p.bad("anchor")) p.seal(String(r["anchor"]?.quote), (m) => (p.data["anchor"] = { ...r["anchor"], quote: m }));
    },
  },
  {
    // A plan's texts are gone with its run: the card can no longer be approved.
    name: "agent_widget_bindings",
    model: "agentWidgetBinding",
    as: ["org"],
    select: ["id", "data"],
    plan: (p) => p.fix("data", () => Prisma.DbNull),
  },
  {
    // A skill proposal made before its text was sealed can't be reviewed: closed, its text dropped.
    name: "agent_requests",
    model: "agentRequest",
    as: ["org"],
    select: ["id", "status", "proposedContent"],
    where: () => ({ requestType: "skill_update", proposedContent: { not: null } }),
    plan: (p, r) => {
      if (!p.bad("proposedContent")) return;
      p.cas["proposedContent"] = r["proposedContent"];
      p.data["proposedContent"] = null;
      if (r["status"] === "pending") {
        p.cas["status"] = "pending";
        p.data["status"] = "rejected";
        p.data["reviewNote"] = "Closed: a proposal made before texts were encrypted can't be reviewed. Propose it again.";
      }
    },
  },
];

type Delegate = { findMany(a: object): Promise<Row[]>; updateMany(a: object): Promise<{ count: number }> };
const delegate = (model: string) => (prisma as unknown as Record<string, Delegate>)[model]!;

/** Prisma `select` from "a" and "rel.b" paths. */
const selectOf = (paths: string[]) => {
  const select: Row = {};
  for (const path of paths) {
    const [head, ...rest] = path.split(".");
    if (rest.length) (select[head!] ??= { select: {} }).select[rest.join(".")] = true;
    else select[head!] = true;
  }
  return select;
};

type Who = { principal: Principal; ids: string[]; orgId: string };

/** Who reads a table: every person, one person of each org, or each agent of each org. */
async function readers(as: Table["as"][number]): Promise<Who[]> {
  const people = await prisma.user.findMany({ select: { id: true, orgId: true }, orderBy: { id: "asc" } });
  const one = async (u: { id: string; orgId: string }): Promise<Who> => {
    const principal = await userPrincipal(u.id, u.orgId);
    return { principal, ids: principal.kind === "user" ? [...principal.ids] : [u.id], orgId: u.orgId };
  };
  if (as === "person") return Promise.all(people.map(one));
  const orgPeople = [...new Map(people.map((p) => [p.orgId, p])).values()];
  if (as === "org") return Promise.all(orgPeople.map(one));
  const agents = (await Promise.all(orgPeople.map(async (u) => runAs((await one(u)).principal, () => prisma.agent.findMany({ select: { orgId: true, slug: true } })))))
    .flat()
    .filter((a, i, all) => all.findIndex((b) => b.orgId === a.orgId && b.slug === a.slug) === i);
  return agents.map((a) => ({ principal: agentPrincipal(a.orgId, a.slug), ids: ["agent"], orgId: a.orgId }));
}

async function main(): Promise<void> {
  const start = resumeTable ? TABLES.findIndex((t) => t.name === resumeTable) : 0;
  if (start < 0) throw new Error(`--resume: no table ${resumeTable} (one of ${TABLES.map((t) => t.name).join(", ")})`);
  let left = 0;
  for (const table of TABLES.slice(start)) {
    const key = table.key ?? ["id"];
    const counts = { rows: 0, written: 0, skipped: 0, failed: 0, cols: {} as Record<string, number> };
    const sweep = async (who: Who): Promise<void> => {
      for (let cursor: Row | undefined; ; ) {
        const rows = await delegate(table.model).findMany({
          select: selectOf(table.select),
          ...(table.where ? { where: table.where(who.ids) } : {}),
          orderBy: key.map((k) => ({ [k]: "asc" })),
          take: batch,
          ...(cursor ? { skip: 1, cursor: key.length > 1 ? { [key.join("_")]: cursor } : cursor } : {}),
        });
        if (!rows.length) break;
        for (const r of rows) {
          const plan = new Plan(table.model.replace(/^./, (c) => c.toUpperCase()), r);
          await table.plan(plan, r);
          if (!plan.cols.size) continue;
          counts.rows++;
          for (const c of plan.cols) counts.cols[c] = (counts.cols[c] ?? 0) + 1;
          if (dryRun) continue;
          if (table.running && r["status"] === "running") {
            counts.skipped++;
            continue;
          }
          try {
            await plan.store?.();
            const markers = plan.texts.length ? await sealHeld(await table.owner!(r, who), plan.texts.map((t) => t.text), "backfill") : [];
            plan.texts.forEach((t, i) => t.set(markers[i]!));
            const where = { ...Object.fromEntries(key.map((k) => [k, r[k]])), ...plan.cas };
            if ((await asSealedImport(() => delegate(table.model).updateMany({ where, data: plan.data }))).count === 1) counts.written++;
            else counts.skipped++;
          } catch (err) {
            counts.failed++;
            console.warn(`[g4-backfill-run-text] ${table.name}:${key.map((k) => r[k]).join("/")}: ${errMsg(err)} (resume with --resume ${table.name})`);
          }
        }
        cursor = Object.fromEntries(key.map((k) => [k, rows[rows.length - 1]![k]]));
      }
    };
    for (const as of table.as) for (const who of await readers(as)) await runAs(who.principal, () => sweep(who));
    left += dryRun ? counts.rows : counts.failed + counts.skipped;
    const cols = Object.entries(counts.cols).map(([c, n]) => `${c}=${n}`).join(" ");
    console.log(`[g4-backfill-run-text] ${table.name} plainRows=${counts.rows} ${cols}${dryRun ? " (dry run)" : ` written=${counts.written} skipped=${counts.skipped} failed=${counts.failed}`}`);
  }
  process.exitCode = left === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(`[g4-backfill-run-text] ${errMsg(err)}`);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
