/**
 * Digital Twin respond/ignore gate — claw-auth side (Memory v2, gap-2).
 *
 * Before the webhook dispatches a twin run for an @mention, this consults the
 * user's LEARNED patterns to decide whether the Twin should reply or stay
 * silent. It gathers (a) recalled response/ignore memories and (b) durable
 * behavioural stats (TwinBehaviorSignal), then asks the data plane's gate, which
 * opens the message Spaces sealed to it (plane/twin_gate.rs). FAIL-CLOSED:
 * any error / no data → STAY SILENT (the twin only posts confident replies). A
 * wrong silence is recoverable — the daily pipeline reconciles it into a
 * should-have-replied signal if the user answers themselves; a wrong post AS the
 * user is not. Only used when the user opted into the "learned" respond policy;
 * "always" skips this entirely.
 */

import { DIGITAL_TWIN_BANK_ID, getMemoryProvider } from "xyne-claw-shared";
import { errMsg } from "../lib/errors.js";
import { prisma } from "../db.js";
import { listClawMessages } from "xyne-claw-shared/mcp/spaces-api/messages";
import { spacesUserIdForClawUser } from "../lib/users-jit.js";
import { resolveAuthForUser } from "./userMemoryFetcher.js";
import { recordGateEvent } from "./digitalTwinPipelineEvents.js";
import { createLogger, createTraceId } from "../logger.js";
import type { SealedMention, TwinGateReply } from "../lib/data-plane.js";
import { twinShouldLook } from "../lib/twin-texts.js";

const logger = createLogger("twin-respond-gate-client", createTraceId());
const memory = getMemoryProvider();

export interface TwinRespondDecision {
  respond: boolean;
  confidence: number;
  /** Markers of the reason and of the message's start, sealed for the twin's owner; none when the gate gave no answer. */
  reason?: string;
  preview?: string;
}

/** Fail-CLOSED default: when the gate can't reach a decision (no sealed message,
 *  data plane or model unavailable) DON'T post. respond:false so the webhook stays
 *  silent; the silence is recorded as pending and reconciled later if the user
 *  replies themselves. */
export const FAIL_CLOSED: TwinRespondDecision = { respond: false, confidence: 0 };

/** Run a read whose failure must never break the gate: any throw → `fallback`. */
const bestEffort = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await fn();
  } catch {
    return fallback;
  }
};

async function ratio(where: Record<string, unknown>): Promise<{ r: number; ig: number } | null> {
  const g = await prisma.twinBehaviorSignal.groupBy({ by: ["outcome"], where, _count: { _all: true } });
  const r = g.find((x) => x.outcome === "responded")?._count._all ?? 0;
  const ig = g.find((x) => x.outcome === "ignored")?._count._all ?? 0;
  return r + ig > 0 ? { r, ig } : null;
}

/** Human-readable stats: overall + THIS channel + THIS sender — the per-sender /
 *  per-channel breakdown is a much stronger signal than the overall rate. */
async function fetchStats(userId: string, a: RespondGateArgs): Promise<string> {
  return bestEffort(async () => {
    const overall = await ratio({ userId });
    if (!overall) return "";
    const parts = [`overall responded ${overall.r}/${overall.r + overall.ig}`];
    if (a.channelId) {
      const c = await ratio({ userId, channelId: a.channelId });
      if (c) parts.push(`in ${a.channelName ? `#${a.channelName}` : "this channel"} responded ${c.r}/${c.r + c.ig}`);
    }
    if (a.senderId) {
      const c = await ratio({ userId, actorId: a.senderId });
      if (c) parts.push(`to ${a.senderName ? `@${a.senderName}` : "this person"} responded ${c.r}/${c.r + c.ig}`);
    }
    return parts.join("; ");
  }, "");
}

/** Thread-participation signal: is the user already active in this conversation,
 *  i.e. has authored at least one message in it? Uses MESSAGE AUTHORSHIP — the
 *  ground truth. NOT conversationParticipant.lastReplyAt, which is
 *  conversation-level (populated for every participant once the thread has any
 *  activity — including merely being @-mentioned), so it would report "active"
 *  for threads the user never posted in and make the twin always reply. */
async function isThreadParticipant(userId: string, conversationId: string): Promise<boolean> {
  return bestEffort(async () => {
    const auth = await resolveAuthForUser(userId);
    if (!auth) return false;
    // Message.senderId is Spaces' workspace-scoped id; userId here is canonical.
    const spacesUserId = await spacesUserIdForClawUser(userId, auth.workspaceId).catch(() => userId);
    const rows = await listClawMessages({ senderId: spacesUserId, conversationId, limit: 1 }, auth);
    return rows.length > 0;
  }, false);
}

// An earlier message's preview is a marker: the data plane puts its text in, cut to the same 120 characters.

/** Feedback corrections: cases where the gate WRONGLY stayed silent (the twin
 *  didn't reply but the user did). Fed to the gate as high-priority guidance. */
async function fetchCorrections(userId: string): Promise<string[]> {
  return bestEffort(async () => {
    const rows = await prisma.twinBehaviorSignal.findMany({
      where: { userId, shouldHaveResponded: true },
      orderBy: { occurredAt: "desc" },
      take: 4,
      select: { channelType: true, triggerPreview: true },
    });
    return rows
      .filter((r) => r.triggerPreview)
      .map(
        (r) =>
          `CORRECTION — the twin previously stayed SILENT but the user DID respond themselves (${r.channelType ?? "?"}): "${r.triggerPreview!.slice(0, 120)}". Lean toward REPLYING to similar messages.`,
      );
  }, []);
}

/**
 * Record that the twin STAYED SILENT for this mention (gate said ignore). Keyed
 * on the trigger messageId so the daily assembler can later reconcile it: if the
 * user replied themselves, it flags shouldHaveResponded (a wrong silence) which
 * feeds future decisions. outcome starts "pending" until the assembler resolves it.
 */
export async function recordTwinSilence(
  userId: string,
  args: {
    sourceMessageId?: string;
    channelId?: string;
    channelName?: string;
    senderId?: string;
    occurredAt?: string | number;
  },
  decision: TwinRespondDecision,
): Promise<void> {
  if (!args.sourceMessageId) return;
  try {
    const occurredAt = args.occurredAt ? new Date(args.occurredAt) : new Date();
    const gate = {
      gateDecision: "ignore",
      gateConfidence: decision.confidence,
      gateReason: decision.reason ?? null,
      gateAt: new Date(),
    };
    await prisma.twinBehaviorSignal.upsert({
      where: { userId_sourceMessageId: { userId, sourceMessageId: args.sourceMessageId } },
      create: {
        userId,
        eventType: "mention",
        outcome: "pending",
        channelId: args.channelId ?? null,
        channelName: args.channelName ?? null,
        channelType: null,
        actorId: args.senderId ?? null,
        sourceMessageId: args.sourceMessageId,
        triggerPreview: decision.preview ?? null,
        occurredAt,
        ...gate,
      },
      update: gate,
    });
  } catch (err) {
    logger.warn("[twin-respond-gate] recordTwinSilence failed", {
      userId,
      err: errMsg(err),
    });
  }
}

/** The user's recalled response/ignore facts + a few recent ignored examples. */
async function fetchPatterns(userId: string): Promise<string[]> {
  const patterns: string[] = [];
  const seen = new Set<string>();
  const add = (text: string) => {
    if (text && !seen.has(text)) { seen.add(text); patterns.push(text); }
  };

  // Recalled memories carrying EVERY tag in `tags`, re-filtered in JS because
  // Hindsight's tag filter over-matches (see memory-search.ts). Stops at 6.
  const recallInto = (query: string, tags: string[]) =>
    bestEffort(async () => {
      const hits = await memory.recall(DIGITAL_TWIN_BANK_ID, query, { budget: "low", tags, maxTokens: 1500 });
      for (const m of hits) {
        if (tags.every((t) => (m.tags ?? []).includes(t))) add(m.text);
        if (patterns.length >= 6) break;
      }
    }, undefined);

  // 1. SHARP: memories the curator explicitly labelled as respond/ignore
  //    behaviour (subsystem:triage).
  await recallInto(
    "when the user responds versus ignores messages and @mentions — who and what they engage with vs stay silent on",
    [`user:${userId}`, "subsystem:triage"],
  );
  // 2. FALLBACK: broad semantic recall — covers memories written before the
  //    triage facet existed / not yet re-backfilled.
  if (patterns.length < 6) {
    await recallInto(
      "how the user decides when to respond to or ignore messages and @mentions; their response patterns and what they ignore",
      [`user:${userId}`],
    );
  }
  // 3. Recent ignored examples — not capped by the 6-pattern limit above.
  await bestEffort(async () => {
    const ignored = await prisma.twinBehaviorSignal.findMany({
      where: { userId, outcome: "ignored", triggerPreview: { not: null } },
      orderBy: { occurredAt: "desc" },
      take: 4,
      select: { channelType: true, triggerPreview: true },
    });
    for (const s of ignored) {
      if (s.triggerPreview) add(`Previously IGNORED (${s.channelType ?? "?"}): "${s.triggerPreview.slice(0, 120)}"`);
    }
  }, undefined);
  return patterns;
}

export interface RespondGateArgs {
  /** The message as Spaces sealed it; an event without it gets no answer. */
  mention: SealedMention | undefined;
  channelName?: string;
  channelId?: string;
  conversationId?: string;
  senderName?: string;
  senderId?: string;
  /** The triggering message id — keys the gate pipeline event (optional). */
  sourceMessageId?: string;
}

export async function shouldTwinRespond(userId: string, args: RespondGateArgs): Promise<TwinRespondDecision> {
  const tStart = Date.now();
  // Record every check, failed ones as status="error", for the pipeline UI. Best-effort; never throws.
  const record = (outcome: { decided: TwinGateReply } | { error: string }): void => {
    void recordGateEvent({
      userId,
      ...(args.channelName ? { channelName: args.channelName } : {}),
      ...(args.senderName ? { senderName: args.senderName } : {}),
      ...(args.sourceMessageId ? { sourceMessageId: args.sourceMessageId } : {}),
      durationMs: Date.now() - tStart,
      ...outcome,
    });
  };
  if (!args.mention) {
    record({ error: "the event has no sealed message" });
    return FAIL_CLOSED;
  }

  try {
    // EVERY mention goes through the gate — no deterministic short-circuits.
    // Thread-participation is still computed and fed to it as a strong "respond"
    // signal rather than a hard rail.
    const [patterns, corrections, stats, inThread] = await Promise.all([
      fetchPatterns(userId),
      fetchCorrections(userId),
      fetchStats(userId, args),
      args.conversationId ? isThreadParticipant(userId, args.conversationId) : Promise.resolve(false),
    ]);
    const decided = await twinShouldLook(args.mention, {
      ...(args.channelName ? { channelName: args.channelName } : {}),
      ...(args.senderName ? { senderName: args.senderName } : {}),
      // Corrections (wrong-silence cases) are the highest-priority guidance.
      patterns: [...corrections, ...patterns],
      ...(stats ? { stats } : {}),
      inThread,
    });
    record({ decided });
    return { respond: decided.respond, confidence: decided.confidence, reason: decided.reason, preview: decided.preview };
  } catch (err) {
    const msg = errMsg(err);
    logger.warn("[twin-respond-gate] no answer — fail-closed (stay silent)", { userId, err: msg });
    record({ error: `gate error: ${msg}` });
    return FAIL_CLOSED;
  }
}
