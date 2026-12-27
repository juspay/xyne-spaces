/**
 * Durable agent-widget → thread binding (backed by the AgentWidgetBinding table).
 *
 * The live card render path (doRenderPrCard / doRenderPlanCard) keeps its state
 * on the Redis SessionContext (fast, 24h TTL, deleted on run completion). This
 * table COMPLEMENTS that: it is the durable index an INBOUND event that fires
 * long after the run ended (e.g. a GitHub/Bitbucket PR-merged webhook) uses to
 * recover the card, thread and agent identity and update the card in place.
 *
 * Generic across widget `kind`:
 *   - 'pr'   → externalKey = normalized PR URL; data = {provider,title,titleTag,descTag,ownerUserId,ticketId,url,desc,repo,number}, title and desc as markers
 *   - 'plan' → externalKey = `<conversationId>:<agentSlug>`; data = {todos,title,desc,document,ownerUserId}
 *
 * For 'plan' the table is more than an index: it is the durable REPLACEMENT for
 * the Redis plan state, so a proposed card stays approvable indefinitely (see
 * the Plan bindings section below).
 *
 * Everything here is BEST-EFFORT: a binding write/read must never break card
 * rendering, so callers wrap in try/catch.
 */
import { createHmac } from "node:crypto";
import { Prisma, type AgentWidgetBinding } from "@prisma/client";
import { isRefsOnly } from "xyne-claw-shared/text-refs";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { AGENT_RUN_USER } from "./agent-owned-run.js";
import { heldOwnerOfRun, sealHeld } from "./data-plane.js";

export type WidgetKind = "pr" | "plan";

/**
 * Normalize a PR URL into a stable join key: lowercase, strip protocol, strip
 * query/fragment, strip trailing slashes. Both sides derive their URL from the
 * same Bitbucket Server self-link (the agent's create_pull_request response and
 * the webhook's links.self[0].href), so after this normalization they match —
 * this is the reliable join key (repo strings differ: the agent builds
 * "PROJECT/repo" while the webhook exposes project.key + repo.slug separately).
 */
export function normalizePrUrl(url: string): string {
  const withoutScheme = url.trim().toLowerCase().replace(/^https?:\/\//, "");
  const cut = withoutScheme.search(/[?#]/);
  const path = cut === -1 ? withoutScheme : withoutScheme.slice(0, cut);
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 47) end -= 1;
  return path.slice(0, end);
}

export interface WidgetBindingInput {
  orgId: string;
  kind: WidgetKind;
  screenId: string;
  externalKey?: string | null;
  conversationId: string;
  channelId: string;
  messageId?: string | null;
  spacesAppId: string;
  spacesAppUserId: string;
  agentSlug?: string | null;
  status?: string | null;
  data?: Record<string, unknown>;
}

/**
 * Upsert a widget binding keyed on (orgId, kind, screenId) — same widget instance
 * in an org ⇒ one row, re-written idempotently on every render. Last-writer-wins, which is
 * correct: if the same PR's card is ever re-posted in a different thread, the
 * most recent thread is where a webhook update should land.
 */
export async function upsertWidgetBinding(input: WidgetBindingInput): Promise<void> {
  const jsonData: Prisma.InputJsonValue | typeof Prisma.JsonNull = input.data
    ? (input.data as Prisma.InputJsonValue)
    : Prisma.JsonNull;
  const common = {
    orgId: input.orgId,
    externalKey: input.externalKey ?? null,
    conversationId: input.conversationId,
    channelId: input.channelId,
    messageId: input.messageId ?? null,
    spacesAppId: input.spacesAppId,
    spacesAppUserId: input.spacesAppUserId,
    agentSlug: input.agentSlug ?? null,
    status: input.status ?? null,
    data: jsonData,
  };
  await prisma.agentWidgetBinding.upsert({
    where: { orgId_kind_screenId: { orgId: input.orgId, kind: input.kind, screenId: input.screenId } },
    create: { kind: input.kind, screenId: input.screenId, ...common },
    update: common,
  });
}

/** Look up `orgId`'s most-recent binding for an inbound event correlate. An empty
 *  key is never a valid correlate (and bindings never store ""), so short-
 *  circuit to avoid a spurious match. */
export async function findWidgetBindingByExternalKey(
  orgId: string,
  kind: WidgetKind,
  externalKey: string,
): Promise<AgentWidgetBinding | null> {
  if (!externalKey) return null;
  return prisma.agentWidgetBinding.findFirst({
    where: { orgId, kind, externalKey },
    orderBy: { updatedAt: "desc" },
  });
}

/** PR convenience: find `orgId`'s binding for a PR URL (normalizes internally). */
export async function findPrBindingByUrl(orgId: string, prUrl: string): Promise<AgentWidgetBinding | null> {
  const key = normalizePrUrl(prUrl);
  if (!key) return null;
  return findWidgetBindingByExternalKey(orgId, "pr", key);
}

/** Record the last rendered status (dedup for provider re-delivery) and,
 *  optionally, the card's messageId and its updated card-rebuild `data`. */
export async function setWidgetBindingStatus(
  id: string,
  status: string,
  messageId?: string,
  data?: Record<string, unknown>,
): Promise<void> {
  await prisma.agentWidgetBinding.update({
    where: { id },
    data: {
      status,
      ...(messageId ? { messageId } : {}),
      ...(data ? { data: data as Prisma.InputJsonValue } : {}),
    },
  });
}

/** The `data` blob a 'pr' binding stores so a webhook can rebuild the card. */
export interface PrBindingData {
  provider: string;
  /** A marker, as is `desc`: sealed for `ownerUserId`, the user of the run that opened the PR. */
  title: string;
  /** The title's keyed digest, by which an event is told from one already shown (isPrTitle). */
  titleTag?: string;
  /** The same for the description (isPrDesc). */
  descTag?: string;
  ownerUserId?: string;
  url?: string;
  ticketId?: string;
  desc?: string;
  repo?: string;
  number?: string | number;
}

export function readPrBindingData(row: AgentWidgetBinding): PrBindingData | null {
  const d = row.data as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return null;
  const provider = typeof d["provider"] === "string" ? (d["provider"] as string) : undefined;
  const title = typeof d["title"] === "string" ? (d["title"] as string) : undefined;
  if (!provider || !title) return null;
  const out: PrBindingData = { provider, title };
  if (typeof d["titleTag"] === "string") out.titleTag = d["titleTag"];
  if (typeof d["descTag"] === "string") out.descTag = d["descTag"];
  if (typeof d["ownerUserId"] === "string") out.ownerUserId = d["ownerUserId"];
  if (typeof d["url"] === "string") out.url = d["url"] as string;
  if (typeof d["ticketId"] === "string") out.ticketId = d["ticketId"] as string;
  if (typeof d["desc"] === "string") out.desc = d["desc"] as string;
  if (typeof d["repo"] === "string") out.repo = d["repo"] as string;
  if (typeof d["number"] === "string" || typeof d["number"] === "number") {
    out.number = d["number"] as string | number;
  }
  return out;
}

const prTitleTag = (screenId: string, title: string): string =>
  createHmac("sha256", CONFIG.actionSigningKey).update(`pr-title.v1.${JSON.stringify([screenId, title])}`).digest("hex");

/** Whether the card `screenId` last showed `title`. */
export const isPrTitle = (screenId: string, data: Pick<PrBindingData, "titleTag">, title: string): boolean =>
  data.titleTag === prTitleTag(screenId, title);

/** As many characters of a description as a git host's event brings (Spaces' prCardStatusForwarder.ts cuts it the same). */
const MAX_EVENT_DESC = 10_000;

/** A description cut to what an event brings; a character cut in half at the end is left out. */
export const eventDesc = (desc: string): string => desc.trim().slice(0, MAX_EVENT_DESC).replace(/[\uD800-\uDBFF]$/, "").trimEnd();

const prDescTag = (screenId: string, desc: string): string =>
  createHmac("sha256", CONFIG.actionSigningKey).update(`pr-desc.v1.${JSON.stringify([screenId, eventDesc(desc)])}`).digest("hex");

/** Whether the card `screenId` last showed `desc`, or a longer text an event would cut to it. */
export const isPrDesc = (screenId: string, data: Pick<PrBindingData, "descTag">, desc: string): boolean =>
  data.descTag === prDescTag(screenId, desc);

/** `data` as its binding stores it: title and description sealed for the PR's owner, with their digests. */
export async function sealedPrData(
  row: { orgId: string; screenId: string; conversationId: string; agentSlug: string | null },
  data: PrBindingData,
): Promise<Record<string, unknown>> {
  const { titleTag: _title, descTag: _desc, ...rest } = data;
  const ownerUserId = data.ownerUserId ?? AGENT_RUN_USER;
  const owner = await heldOwnerOfRun({ orgId: row.orgId, userId: ownerUserId, agentSlug: row.agentSlug ?? "", conversationId: row.conversationId });
  const [title, desc] = await sealHeld(owner, [data.title, data.desc ?? ""], "held");
  return {
    ...rest,
    ownerUserId,
    title,
    ...(desc ? { desc } : {}),
    // A title that came as a marker is unknown here: the next event shows its own.
    ...(isRefsOnly(data.title) ? {} : { titleTag: prTitleTag(row.screenId, data.title) }),
    ...(data.desc && !isRefsOnly(data.desc) ? { descTag: prDescTag(row.screenId, data.desc) } : {}),
  };
}

// ── Plan bindings ────────────────────────────────────────────────────────────
// A proposed plan card is actionable indefinitely, but every piece of state the
// approve/reject handler needs used to live in Redis (SessionContext + the
// `plan-active-card:` pointer, both 24h TTL). Past that window — or after any
// Redis restart — the card was still on screen but every tap 409'd with "This
// plan is no longer active". These bindings are the durable mirror: they carry
// the executable todos, the card's routing, and the proposer, so approval works
// days later with no Redis state at all. Redis stays the fast path; this is the
// fallback and, for liveness (`status`), the authority.

/** Lifecycle of a proposed plan card. Only 'proposed' is actionable. */
export type PlanBindingStatus = "proposed" | "approved" | "rejected" | "superseded";

/** The `data` blob a 'plan' binding stores so an approval long after the run
 *  ended can rebuild the card and dispatch Turn 2 from the row alone. */
export interface PlanBindingData {
  todos: { id: string; title: string }[];
  title?: string;
  desc?: string;
  document?: string;
  /** The run that proposed the plan: the texts above are markers of its replies. */
  runId?: string;
  /** The user the plan was proposed to — the ONLY one who may approve/reject. */
  ownerUserId: string;
}

/** One row per posted plan card. Keyed on the card's own messageId (unique per
 *  card), which is also what a flow-action arrives carrying. */
export function planScreenId(messageId: string): string {
  return `agent-plan-${messageId}`;
}

/** Conversation correlate for 'plan' rows — lets a re-plan find the outstanding
 *  proposal to supersede without the Redis pointer. Rides the existing
 *  (kind, externalKey) index. */
export function planExternalKey(conversationId: string, agentSlug: string): string {
  return `${conversationId}:${agentSlug}`;
}

export function readPlanBindingData(row: AgentWidgetBinding): PlanBindingData | null {
  const d = row.data as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return null;
  const ownerUserId = typeof d["ownerUserId"] === "string" ? (d["ownerUserId"] as string) : "";
  const rawTodos = Array.isArray(d["todos"]) ? (d["todos"] as unknown[]) : [];
  const todos = rawTodos
    .filter(
      (t): t is { id: string; title: string } =>
        !!t &&
        typeof t === "object" &&
        typeof (t as { id?: unknown }).id === "string" &&
        typeof (t as { title?: unknown }).title === "string",
    )
    .map((t) => ({ id: t.id, title: t.title }));
  // A plan with no owner or no executable steps can't be approved — treat the
  // row as unusable rather than half-resolving it.
  if (!ownerUserId || todos.length === 0) return null;
  const out: PlanBindingData = { todos, ownerUserId };
  if (typeof d["title"] === "string") out.title = d["title"] as string;
  if (typeof d["desc"] === "string") out.desc = d["desc"] as string;
  if (typeof d["document"] === "string") out.document = d["document"] as string;
  if (typeof d["runId"] === "string") out.runId = d["runId"] as string;
  return out;
}

/** Record a freshly posted proposed plan card. Best-effort like every binding
 *  write — a failure here costs durability, never the card itself. */
export async function upsertPlanBinding(input: {
  orgId: string;
  conversationId: string;
  channelId: string;
  messageId: string;
  spacesAppId: string;
  spacesAppUserId: string;
  agentSlug: string;
  data: PlanBindingData;
}): Promise<void> {
  await upsertWidgetBinding({
    orgId: input.orgId,
    kind: "plan",
    screenId: planScreenId(input.messageId),
    externalKey: planExternalKey(input.conversationId, input.agentSlug),
    conversationId: input.conversationId,
    channelId: input.channelId,
    messageId: input.messageId,
    spacesAppId: input.spacesAppId,
    spacesAppUserId: input.spacesAppUserId,
    agentSlug: input.agentSlug,
    status: "proposed" satisfies PlanBindingStatus,
    data: input.data as unknown as Record<string, unknown>,
  });
}

/** The binding for the exact card a flow-action targets. */
export async function findPlanBindingByMessageId(
  messageId: string,
): Promise<AgentWidgetBinding | null> {
  if (!messageId) return null;
  return prisma.agentWidgetBinding.findFirst({
    where: { kind: "plan", screenId: planScreenId(messageId) },
  });
}

/** The still-actionable proposal in a thread, if any — used by the re-plan path
 *  to grey out the card it supersedes. */
export async function findProposedPlanBinding(
  conversationId: string,
  agentSlug: string,
): Promise<AgentWidgetBinding | null> {
  if (!conversationId || !agentSlug) return null;
  return prisma.agentWidgetBinding.findFirst({
    where: {
      kind: "plan",
      externalKey: planExternalKey(conversationId, agentSlug),
      status: "proposed" satisfies PlanBindingStatus,
    },
    orderBy: { updatedAt: "desc" },
  });
}

/**
 * Durable single-use gate: flip 'proposed' → terminal, atomically. The WHERE
 * clause is the lock — Postgres serializes the two UPDATEs of a double-tap and
 * the loser matches 0 rows. This replaces the Redis `flow-action:plan:` NX key
 * for any card that has a binding, because that key expires while the card does
 * not: past its TTL a plan could otherwise be approved twice.
 */
export async function consumePlanBinding(
  screenId: string,
  next: PlanBindingStatus,
): Promise<boolean> {
  const { count } = await prisma.agentWidgetBinding.updateMany({
    where: { kind: "plan", screenId, status: "proposed" satisfies PlanBindingStatus },
    data: { status: next },
  });
  return count === 1;
}

/** Mark a proposal terminal without the single-use semantics (supersede). */
export async function markPlanBindingStatus(
  id: string,
  status: PlanBindingStatus,
): Promise<void> {
  await prisma.agentWidgetBinding.update({ where: { id }, data: { status } });
}
