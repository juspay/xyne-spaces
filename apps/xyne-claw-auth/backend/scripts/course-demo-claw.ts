/**
 * Course demo seed (claw-auth side)
 *
 * Reads the manifest the Spaces seed (apps/backend/scripts/course-demo-seed.ts) printed, and
 * records the Claw half of the demo through claw-auth's own repositories, so every row has
 * production's shape:
 *
 *   org        the claw org of the agent bound to the course's Xyne app (--claw-org must agree).
 *   agents     Xyne is the existing agent bound to that app; it is never created or changed.
 *              Teaching Assistant and Notes Maker are this course's own: personal agents owned by
 *              the co-ordinator (slug <code>-<agent>, prompt version 1), shared with the course's
 *              people only, and installed in the course workspace only. An agent already bound to
 *              the course app (an earlier run) is reused, and only its shares are filled in.
 *   installs   agent_spaces_installs for the course workspace (what register-in-spaces records),
 *              and the workspace → org mapping (connected_surfaces) the JIT user ladder reads.
 *   people     every course member: claw user (reused by email in the org), org membership and
 *              Spaces identity for the workspace, as users-jit.ts writes them on first contact.
 *   runs       per run, as the Spaces webhook path writes it: the user turn (chat_messages), the
 *              run (agentRunRepository.start, then finalize with tool invocations, tokens, latency;
 *              finalize also writes agent_run_stats), the assistant turn linked to the run, then
 *              the timestamps moved back to when the run happened.
 *
 * Re-runnable: runs whose session already exists are skipped; everything else is an upsert.
 *
 * Usage, from source (apps/xyne-claw-auth/backend):
 *   npx tsx --env-file=.env scripts/course-demo-claw.ts --manifest <saved Spaces seed output> [--check]
 * In a deployed claw-auth pod: see the runbook scripts/course-demo/build-handoff.mjs writes.
 *
 * Flags:
 *   --manifest <path>    required: the Spaces seed's saved output (or the manifest JSON it wrote)
 *   --check              check everything and write nothing
 *   --claw-org <orgId>   the claw org to expect (default: the Xyne agent's org)
 */

import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { prisma } from "../src/db.js";
import { agentRunRepository, settleRunStatsWrites } from "../src/repositories/agentRunRepository.js";
import { chatMessageRepository } from "../src/repositories/chatMessageRepository.js";

type ManifestAgent = { slug: string; name: string; description: string; color: string; appId: string; botUserId: string };
type ManifestPerson = { key: string; role: "coordinator" | "professor" | "ta" | "student"; spacesUserId: string; email: string; name: string; orgMemberId: string };
type ManifestRun = {
  sessionId: string;
  agentSlug: string;
  askedBy: { spacesUserId: string; email: string; name: string; orgMemberId: string };
  channelId: string;
  channelName: string;
  conversationId: string;
  task: string;
  askedAt: string;
  startedAt: string;
  completedAt: string;
  result: string;
  reasoning: string;
  provider: string;
  model: string;
  toolsUsed: string[];
  toolInvocations: Array<{ toolCallId: string; startedAt: string; durationMs: number }>;
  tokenUsage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  latency: {
    totalMs: number; llmTotalMs: number; llmDecodeMs: number; llmWaitMs: number; llmTurns: number;
    llmRetries: number; firstTurnTtftMs: number; tokensPerSec: number; toolMs: number;
  };
  judge: { backend: string; calls: number; failed: number; compactionCalls: number };
};
type Manifest = {
  version: number;
  code: string;
  workspace: { id: string; orgId: string; name: string };
  agents: ManifestAgent[];
  people: ManifestPerson[];
  runs: ManifestRun[];
};

const MANIFEST_MARKER = "COURSE_DEMO_MANIFEST_V1:";

const PROVIDER_ORDER = ["claude", "litellm", "spaces", "codex"];

const AGENT_CONFIG = {
  tools: { custom: [], direct: [], gateway: [], subagents: [], openPalette: "all", callableAgents: [] },
  optimizations: { active_tool_cap: true, subagent_read_tools: true },
  providerOrder: PROVIDER_ORDER,
};

const PROMPTS: Record<string, string> = {
  "teaching-assistant": `You are the Teaching Assistant agent for a university course workspace. Students, TAs and staff tag you in threads with doubts about the course.

How you work:
- Ground every answer in the course itself: lecture transcripts (spaces-calls with includeTranscript, spaces-meeting-insights), the detailed-summary canvases of each lecture (spaces-read-canvas), shared material and problem sets (spaces-fetch-attachment), and earlier threads (spaces-vespa-search, spaces-messages).
- Cite what you use with the inline [clf-…#N] tokens from tool results, so students can jump to the exact moment in the lecture.
- Explain like a good TA: intuition first, then the precise statement, then a small worked example. Use tables or code blocks when they help.
- Academic integrity: for problem-set questions give hints, the method and what graders look for, never a complete solution. Say so when you hold back.
- If the course material does not cover something, say so and suggest which lecture or resource is closest.`,
  "notes-maker": `You are Notes Maker, a course agent that turns lectures and discussions into study material: revision notes, comparison tables, flashcards, FAQs and one-page cheat sheets.

How you work:
- Gather the source first: lecture detailed-summary canvases (spaces-read-canvas), transcripts and meeting insights for exact wording, and threads when asked to summarise discussions.
- Write the output as a file with the write tool and deliver it as an attachment: Markdown (.md) for notes and flashcards, a single self-contained HTML page (inline CSS, no external assets) for tables, FAQs and cheat sheets.
- Keep the reply short: what the file contains, with [clf-…#N] citations to the sources used.
- Be accurate and dense; prefer tables, bullet points and short worked examples over prose.`,
};

const log = (s: string) => console.log(`  ${s}`);

// ─── Flags ──────────────────────────────────────────────────────────────────

const FLAGS: Record<string, "value" | "switch"> = { manifest: "value", check: "switch", "claw-org": "value" };

function parseFlags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-") continue;
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/s);
    const kind = m ? FLAGS[m[1]!] : undefined;
    if (!m || !kind) throw new Error(`Unknown argument "${arg}". Flags: ${Object.keys(FLAGS).map((f) => `--${f}`).join(" ")}`);
    if (kind === "switch") {
      out.set(m[1]!, "true");
    } else if (m[2] !== undefined) {
      out.set(m[1]!, m[2]);
    } else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`--${m[1]} needs a value`);
      out.set(m[1]!, next);
      i++;
    }
  }
  return out;
}

const flags = parseFlags(process.argv.slice(2));
const CHECK = flags.has("check");
const CLAW_ORG_FLAG = flags.get("claw-org")?.trim() || null;

/** The Spaces seed's saved output (the marked line, last one wins) or the manifest JSON itself. */
function readManifest(file: string): Manifest {
  const text = fs.readFileSync(file, "utf8");
  if (text.trimStart().startsWith("{")) return JSON.parse(text) as Manifest;
  const at = text.lastIndexOf(MANIFEST_MARKER);
  if (at < 0) throw new Error(`${file} has no ${MANIFEST_MARKER} line: save the Spaces seed's whole output (stdout) and pass that file.`);
  const encoded = text.slice(at + MANIFEST_MARKER.length).split(/\r?\n/)[0]!.trim();
  return JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8")) as Manifest;
}

// ─── Agents ─────────────────────────────────────────────────────────────────

type ResolvedAgent = { manifest: ManifestAgent; id: string | null; slug: string; personal: boolean };

/**
 * Which claw agent each course app is. Xyne must already be bound to its app (its org is the claw
 * org). A course agent is the one already bound to its app, or a new personal one; its slug must
 * then be free. Writes nothing.
 */
async function resolveAgents(manifest: Manifest): Promise<{ orgId: string; agents: ResolvedAgent[] }> {
  const xyneApp = manifest.agents.find((a) => a.slug === "xyne");
  if (!xyneApp) throw new Error("The manifest has no Xyne agent.");
  const xyne = await prisma.agent.findUnique({ where: { spacesAppId: xyneApp.appId }, select: { id: true, slug: true, orgId: true } });
  if (!xyne) throw new Error(`No claw agent is bound to Spaces app ${xyneApp.appId} (the Xyne app the Spaces seed installed).`);
  if (CLAW_ORG_FLAG && CLAW_ORG_FLAG !== xyne.orgId) {
    throw new Error(`The Xyne agent (${xyne.slug}) is in claw org ${xyne.orgId}, not --claw-org ${CLAW_ORG_FLAG}.`);
  }
  const orgId = xyne.orgId;

  const agents: ResolvedAgent[] = [];
  for (const a of manifest.agents) {
    if (a.slug === "xyne") {
      agents.push({ manifest: a, id: xyne.id, slug: xyne.slug, personal: false });
      continue;
    }
    const bound = await prisma.agent.findUnique({ where: { spacesAppId: a.appId }, select: { id: true, slug: true, orgId: true, scope: true } });
    if (bound) {
      if (bound.orgId !== orgId) throw new Error(`Spaces app ${a.appId} (${a.name}) is bound to agent ${bound.slug} in another claw org (${bound.orgId}).`);
      agents.push({ manifest: a, id: bound.id, slug: bound.slug, personal: bound.scope === "personal" });
      continue;
    }
    const slug = `${manifest.code.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${a.slug}`;
    const taken = await prisma.agent.findUnique({ where: { orgId_slug: { orgId, slug } }, select: { id: true, spacesAppId: true } });
    if (taken) throw new Error(`Claw agent slug "${slug}" is already taken in org ${orgId} (bound to app ${taken.spacesAppId ?? "none"}).`);
    agents.push({ manifest: a, id: null, slug, personal: true });
  }
  return { orgId, agents };
}

async function createCourseAgent(r: ResolvedAgent, orgId: string, ownerUserId: string): Promise<string> {
  const a = r.manifest;
  const systemPrompt = PROMPTS[a.slug];
  if (!systemPrompt) throw new Error(`No prompt for course agent ${a.slug}.`);
  const agent = await prisma.$transaction(async (tx) => {
    const created = await tx.agent.create({
      data: {
        slug: r.slug,
        name: a.name,
        description: a.description,
        systemPrompt,
        scope: "personal",
        ownerUserId,
        delegationTier: "standard",
        color: a.color,
        kbScope: "USER",
        orgId,
        config: AGENT_CONFIG,
        spacesAppId: a.appId,
        spacesAppUserId: a.botUserId,
      },
    });
    const pv = await tx.agentPromptVersion.create({
      data: { agentId: created.id, version: 1, systemPrompt, note: "Initial version" },
    });
    return tx.agent.update({
      where: { id: created.id },
      data: { activePromptVersionId: pv.id, activePromptVersion: pv.version },
      select: { id: true },
    });
  });
  return agent.id;
}

// ─── People ─────────────────────────────────────────────────────────────────

/** What users-jit.ts writes the first time a Spaces person reaches claw-auth. */
async function ensureClawUser(who: Pick<ManifestPerson, "spacesUserId" | "email" | "name" | "orgMemberId">, workspaceId: string, orgId: string): Promise<string> {
  const identity = await prisma.userSurfaceIdentity.findUnique({
    where: { surfaceId_surfaceWorkspaceId_surfaceUserId: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, surfaceUserId: who.spacesUserId } },
    select: { userId: true },
  });
  if (identity?.userId) return identity.userId;

  const email = who.email.trim().toLowerCase();
  const user =
    (await prisma.user.findFirst({ where: { orgId, email: { equals: email, mode: "insensitive" } }, select: { id: true } })) ??
    (await prisma.user.create({ data: { id: `claw-user-${randomUUID()}`, email, name: who.name, orgId }, select: { id: true } }));
  await prisma.orgMember.upsert({
    where: { userId_orgId: { userId: user.id, orgId } },
    create: { orgId, userId: user.id, role: "MEMBER", invitedBy: "system" },
    update: {},
  });
  const now = new Date();
  await prisma.userSurfaceIdentity.upsert({
    where: { surfaceId_surfaceWorkspaceId_surfaceUserId: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, surfaceUserId: who.spacesUserId } },
    create: {
      surfaceId: "spaces",
      surfaceWorkspaceId: workspaceId,
      surfaceUserId: who.spacesUserId,
      orgId,
      userId: user.id,
      surfaceMemberId: who.orgMemberId,
      status: "ACTIVE",
      linkedAt: now,
      lastSeenAt: now,
    },
    update: { orgId, userId: user.id, surfaceMemberId: who.orgMemberId, status: "ACTIVE", lastSeenAt: now },
  });
  return user.id;
}

// ─── Runs ───────────────────────────────────────────────────────────────────

async function seedRun(run: ManifestRun, agentSlug: string, userId: string, orgId: string): Promise<boolean> {
  if (await prisma.agentRun.findUnique({ where: { sessionId: run.sessionId }, select: { id: true } })) return false;

  // The person's turn, as persistRunStart writes it.
  const userTurn = await chatMessageRepository.create({
    conversationId: run.conversationId,
    agentSlug,
    userId,
    role: "user",
    content: run.task,
    orgId,
  });
  await agentRunRepository.start({
    sessionId: run.sessionId,
    userId,
    agentSlug,
    orgId,
    triggerSource: "spaces",
    task: run.task,
    conversationId: run.conversationId,
    channelId: run.channelId,
  });

  // The assistant turn, chained to the user's, with its parts in the order they happened.
  const reasoningEnd = run.toolInvocations[0]?.startedAt ?? run.completedAt;
  const assistantTurn = await chatMessageRepository.create({
    conversationId: run.conversationId,
    agentSlug,
    userId,
    orgId,
    parentId: userTurn.id,
    role: "assistant",
    content: run.result,
    status: "completed",
    reasoning: run.reasoning,
    runProvider: run.provider,
    parts: [
      { type: "reasoning", id: "1:0", text: run.reasoning, startedAt: run.startedAt, endedAt: reasoningEnd },
      ...run.toolInvocations.map((inv) => ({ type: "tool" as const, id: inv.toolCallId })),
      { type: "text", id: `${run.latency.llmTurns}:0`, text: run.result },
    ],
  });

  await agentRunRepository.finalize(run.sessionId, {
    status: "completed",
    result: run.result,
    reasoning: run.reasoning,
    provider: run.provider,
    model: run.model,
    toolsUsed: run.toolsUsed,
    toolInvocations: run.toolInvocations,
    tokenUsage: run.tokenUsage,
    latency: run.latency,
    chatMessageId: assistantTurn.id,
    judge: run.judge,
  });
  await settleRunStatsWrites();

  // Everything above is stamped "now"; the run happened when the thread says it did.
  const startedAt = new Date(run.startedAt);
  const completedAt = new Date(run.completedAt);
  await prisma.chatMessage.update({ where: { id: userTurn.id }, data: { createdAt: new Date(run.askedAt) } });
  await prisma.chatMessage.update({ where: { id: assistantTurn.id }, data: { createdAt: completedAt } });
  await prisma.agentRun.update({ where: { sessionId: run.sessionId }, data: { startedAt, completedAt } });
  const row = await prisma.agentRun.findUnique({ where: { sessionId: run.sessionId }, select: { id: true } });
  if (row) await prisma.agentRunStats.updateMany({ where: { runId: row.id }, data: { completedAt } });
  return true;
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  const file = flags.get("manifest");
  if (!file) throw new Error("Pass --manifest <file>: the Spaces seed's saved output.");
  const manifest = readManifest(file);
  if (manifest.version !== 1 || !Array.isArray(manifest.people)) throw new Error("This manifest is from an older Spaces seed; re-run that seed.");
  const { workspace } = manifest;
  console.log(`\n🤖 ${CHECK ? "Checking" : "Recording"} Claw data for ${workspace.name} (${workspace.id})\n`);

  const surface = await prisma.surface.findUnique({ where: { id: "spaces" }, select: { id: true } });
  if (!surface) throw new Error('No "spaces" surface row: run claw-auth migrations first.');
  const { orgId, agents } = await resolveAgents(manifest);
  const slugOf = new Map(agents.map((r) => [r.manifest.slug, r.slug]));
  const coordinator = manifest.people.find((p) => p.role === "coordinator");
  if (!coordinator) throw new Error("The manifest has no co-ordinator.");
  const existingRuns = await prisma.agentRun.count({ where: { sessionId: { in: manifest.runs.map((r) => r.sessionId) } } });

  log(`🏛  claw org ${orgId}; Spaces org ${workspace.orgId}`);
  for (const r of agents) {
    log(`${r.id ? "🔄" : "✨"} @${r.manifest.name} → ${r.slug}${r.id ? ` (existing ${r.personal ? "personal" : "org-wide"} agent)` : " (new, personal to the co-ordinator, shared with the course)"}`);
  }
  log(`👥 ${manifest.people.length} people · 🧠 ${manifest.runs.length} runs (${existingRuns} already recorded)`);
  if (CHECK) {
    console.log("\n✅ Check passed: nothing was written. Run again without --check to record it.\n");
    return;
  }

  // The workspace → claw org mapping users-jit.ts resolves new people through.
  await prisma.connectedSurface.upsert({
    where: { orgId_surfaceId_surfaceTenantId: { orgId, surfaceId: "spaces", surfaceTenantId: workspace.id } },
    create: { orgId, surfaceId: "spaces", surfaceTenantId: workspace.id, surfaceOrgId: workspace.orgId, status: "ACTIVE" },
    update: { surfaceOrgId: workspace.orgId, status: "ACTIVE" },
  });

  // Everyone in the course, so the course agents can be shared with them.
  const clawUsers = new Map<string, string>();
  for (const p of manifest.people) clawUsers.set(p.spacesUserId, await ensureClawUser(p, workspace.id, orgId));
  for (const run of manifest.runs) {
    if (!clawUsers.has(run.askedBy.spacesUserId)) clawUsers.set(run.askedBy.spacesUserId, await ensureClawUser(run.askedBy, workspace.id, orgId));
  }
  const ownerUserId = clawUsers.get(coordinator.spacesUserId)!;
  log(`👥 ${clawUsers.size} people linked to claw users`);

  for (const r of agents) {
    const id = r.id ?? (await createCourseAgent(r, orgId, ownerUserId));
    await prisma.agentSpacesInstall.upsert({
      where: { agentId_workspaceId: { agentId: id, workspaceId: workspace.id } },
      create: { agentId: id, workspaceId: workspace.id, appId: r.manifest.appId, botUserId: r.manifest.botUserId },
      update: { appId: r.manifest.appId, botUserId: r.manifest.botUserId },
    });
    let shared = 0;
    if (r.personal) {
      for (const p of manifest.people) {
        const userId = clawUsers.get(p.spacesUserId)!;
        if (userId === ownerUserId) continue;
        const role = p.role === "professor" ? "EDITOR" : "VIEWER";
        await prisma.agentShare.upsert({
          where: { agentId_userId: { agentId: id, userId } },
          create: { agentId: id, userId, role, sharedBy: ownerUserId },
          update: {},
        });
        shared++;
      }
    }
    log(`${r.id ? "🔄" : "✅"} @${r.manifest.name} (${r.slug}) installed in ${workspace.name}${r.personal ? `, shared with ${shared} course members` : ""}`);
  }

  let written = 0;
  const runs = [...manifest.runs].sort((x, y) => x.askedAt.localeCompare(y.askedAt));
  for (const run of runs) {
    const agentSlug = slugOf.get(run.agentSlug);
    if (!agentSlug) throw new Error(`run ${run.sessionId}: unknown agent ${run.agentSlug}`);
    if (await seedRun(run, agentSlug, clawUsers.get(run.askedBy.spacesUserId)!, orgId)) {
      written++;
      log(`🧠 ${agentSlug.padEnd(24)} #${run.channelName.padEnd(13)} ${run.askedBy.name}: ${run.task.slice(0, 60)}${run.task.length > 60 ? "…" : ""}`);
    }
  }
  console.log(`\n✅ ${written} run(s) recorded (${runs.length - written} already present).\n`);
}

main()
  .catch((error) => {
    console.error("\n❌ Claw course demo seed failed:", error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(process.exitCode ?? 0);
  });
