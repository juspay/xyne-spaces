/**
 * Digital Twin response feedback — the DEFERRED learning loop.
 *
 * When the Twin proposes a response (a reply draft), we record a
 * `pending` TwinResponseFeedback row. On approve/decline we update it; if the
 * user never acts, the daily job reconciles it to `ignored`. The daily job then
 * distils the DECIDED-but-unlearned rows into the twin's memory (via the same
 * curator the message pipeline uses) — so the twin learns which of its drafts
 * got accepted as-is, edited, declined, or ignored.
 *
 * This replaces the old fire-and-forget `learnFromTwinReply` that ran on EVERY
 * accept (too eager, and it fired the moment the user approved).
 */

import { prisma } from "../db.js";
import { errMsg } from "../lib/errors.js";
import { createLogger } from "../logger.js";
import { asPerson } from "../lib/act-as.js";
import { heldOwnerOfRun, sealHeld } from "../lib/data-plane.js";
import { currentPrincipal, isPersonInOrg } from "../acl/principal.js";
import type { TwinResponseFeedback } from "@prisma/client";
import { twinDeliveryParts, userMemoryText, type UserMemoryRecord, type UserMemoryTextPart, type TwinDelivery } from "xyne-claw-shared";

const log = createLogger("twin-response-feedback");

/** Cap on how much of each part we feed the curator (mirrors the message path). */
const MAX_PART_CHARS = 650;
/** A pending proposal older than this with no action is treated as "ignored". */
const IGNORE_GRACE_MS = 12 * 60 * 60 * 1000;
/** Safety cap on rows distilled per user per daily run. */
const MAX_FEEDBACK_PER_RUN = 200;

type TwinApprovalDecision = "accepted" | "accepted_edited" | "declined";

/** `value` clipped to `max` chars when it is a string, else null. */
const clip = (value: unknown, max: number): string | null => (typeof value === "string" ? value.slice(0, max) : null);

/** The row's texts sealed for the twin's owner (the acting person), its agent and the conversation; null stays null. */
async function sealedTexts(userId: string, agentSlug: string | undefined, conversationId: string, texts: Array<string | null>): Promise<Array<string | null>> {
  const p = currentPrincipal();
  if (!isPersonInOrg(p)) throw new Error("twin-feedback: no org to seal the texts for");
  const owner = agentSlug ? await heldOwnerOfRun({ orgId: p.orgId, userId, agentSlug, conversationId }) : { orgId: p.orgId, userId, conversationId };
  const sealed = await sealHeld(owner, texts.map((t) => t ?? ""), "held");
  return texts.map((t, i) => (t === null ? null : sealed[i]!));
}

/**
 * Write the `pending` row when the reply draft is created. Create-only: a retry
 * (same sourceMessageId) must not clobber a row the user already decided.
 * Skipped when we have no stable sourceMessageId — without it we can't reconcile
 * an "ignored" outcome later, so a pending row would be un-resolvable.
 */
export async function recordTwinApprovalPending(row: {
  userId: string;
  conversationId: string;
  channelId?: string;
  channelName?: string;
  sourceMessageId?: string;
  incomingTask?: string;
  agentSlug?: string;
  delivery: TwinDelivery;
}): Promise<void> {
  if (!row.userId || !row.sourceMessageId) return;
  const { userId, sourceMessageId } = row;
  try {
    // As the twin's owner: their run, or the webhook's signed event for them.
    await asPerson(userId, undefined, async () => {
      const [incomingTask, draftMessage] = await sealedTexts(userId, row.agentSlug, row.conversationId, [
        row.incomingTask ? row.incomingTask.slice(0, 2000) : null,
        row.delivery.message ? row.delivery.message.slice(0, 4000) : null,
      ]);
      await prisma.twinResponseFeedback.upsert({
        where: { userId_sourceMessageId: { userId, sourceMessageId } },
        update: {}, // never overwrite an existing (possibly already-decided) row
        create: {
          userId,
          conversationId: row.conversationId,
          channelId: row.channelId ?? null,
          channelName: row.channelName ?? null,
          sourceMessageId,
          incomingTask: incomingTask ?? null,
          deliveryAction: row.delivery.action,
          deliveryEmoji: row.delivery.emoji ?? null,
          destinationKind: row.delivery.destination?.kind ?? "origin_thread",
          draftMessage: draftMessage ?? null,
          status: "pending",
        },
      });
    });
  } catch (err) {
    log.warn("[twin-feedback] pending write failed", {
      userId: row.userId,
      sourceMessageId: row.sourceMessageId,
      err: errMsg(err),
    });
  }
}

/**
 * Record the user's accept/decline of a reply draft. Updates the pending row (upsert as a backstop if the pending
 * write was missed). Fire-and-forget from the twin-draft route.
 */
export async function recordTwinApprovalOutcome(
  data: Record<string, unknown>,
  status: TwinApprovalDecision,
  finalMessage?: string,
): Promise<void> {
  const text = (key: string): string => (typeof data[key] === "string" ? (data[key] as string) : "");
  const userId = text("mentionedUserId");
  if (!userId) return;
  const sourceMessageId = text("sourceMessageId");
  const conversationId = text("targetConversationId");
  const texts = [finalMessage ? finalMessage.slice(0, 4000) : null, clip(data["messageContent"], 4000), clip(data["incomingTask"], 2000)];
  try {
    // As the twin's owner: the signed callback must be acting for them.
    await asPerson(userId, undefined, async () => {
      const [final, draftMessage, incomingTask] = await sealedTexts(userId, text("agentSlug") || undefined, conversationId, texts);
      const decided = { status, decidedAt: new Date(), ...(final ? { finalMessage: final } : {}) };
      // Fields present on every row, with or without a sourceMessageId.
      const core = {
        userId,
        conversationId,
        deliveryAction: (data["deliveryAction"] as string | undefined) ?? "reply",
        draftMessage: draftMessage ?? null,
        ...decided,
      };
      if (sourceMessageId) {
        await prisma.twinResponseFeedback.upsert({
          where: { userId_sourceMessageId: { userId, sourceMessageId } },
          update: decided,
          create: {
            ...core,
            channelId: (data["targetChannelId"] as string | undefined) ?? null,
            channelName: (data["channelName"] as string | undefined) ?? null,
            sourceMessageId,
            incomingTask: incomingTask ?? null,
            deliveryEmoji: (data["deliveryEmoji"] as string | undefined) ?? null,
            destinationKind: (data["destinationKind"] as string | undefined) ?? null,
          },
        });
      } else {
        await prisma.twinResponseFeedback.create({ data: core });
      }
    });
    log.info("[twin-feedback] recorded outcome", { userId, sourceMessageId: sourceMessageId || "(none)", status });
  } catch (err) {
    log.warn("[twin-feedback] outcome write failed", {
      userId,
      sourceMessageId: sourceMessageId || "(none)",
      status,
      err: errMsg(err),
    });
  }
}

/** Render one feedback row into a curator record. The text spells out the
 *  outcome so the curator can distil "what got accepted vs edited vs declined vs
 *  ignored" without any prompt change. Only the text the user posted counts as
 *  their own line. Exported for unit tests. */
export function renderTwinFeedbackRecord(
  row: Pick<
    TwinResponseFeedback,
    "id" | "channelId" | "channelName" | "incomingTask" | "deliveryAction" | "deliveryEmoji" | "draftMessage" | "finalMessage" | "status" | "decidedAt"
  >,
): UserMemoryRecord {
  const where = row.channelName ? ` in #${row.channelName}` : "";
  const [incoming, draft, final] = [row.incomingTask, row.draftMessage, row.finalMessage].map((s) => (s ?? "").slice(0, MAX_PART_CHARS));
  const reacted = twinDeliveryParts(row.deliveryAction).emoji;
  const reactNote = reacted && row.deliveryEmoji ? ` (with a ${row.deliveryEmoji} reaction)` : "";

  const head = `Someone messaged the user${where}: "${incoming}"`;
  const posted = final || draft;
  let body: UserMemoryTextPart[];
  switch (row.status) {
    case "accepted":
      body = [
        { text: `The Digital Twin proposed a reply${reactNote}, and the user APPROVED it and posted it AS-IS:` },
        { text: `"${posted}"`, own: !!posted },
        { text: "The twin's draft matched how this user actually responds — reinforce this style and judgment." },
      ];
      break;
    case "accepted_edited":
      body = [
        { text: `The Digital Twin proposed${reactNote}:\n"${draft}"\nThe user EDITED it before posting` },
        // Spaces no longer sends the edited text: only that the draft was changed.
        ...(final
          ? [{ text: ", to:" }, { text: `"${final}"`, own: true }, { text: "Learn from what the user changed — that delta is how their real voice differs from the draft." }]
          : [{ text: ". What they changed it to is not recorded: the draft was close, but not how this user would say it." }]),
      ];
      break;
    case "declined":
      // Phrased hard against a TRIAGE reading. The earlier wording ("avoid this
      // kind of response for this sender/topic") was a suppression instruction:
      // the curator's triage facet feeds the respond/ignore gate, so every
      // decline taught the twin to stop drafting for that sender — and a run of
      // declines silently trained it into permanent silence. A decline is
      // feedback on the WORDS, not on whether the message deserved a reply.
      body = [{ text: `The Digital Twin drafted this reply${reactNote} on the user's behalf:\n"${draft}"\nThe user DECLINED the draft — the wording did not sound like them. This is feedback about the twin's VOICE, not about whether this message deserved a reply: the user was asked to approve a draft, and rejected THE DRAFT. Infer what about the phrasing, tone, length or register was wrong, so the next draft for a message like this sounds more like the user. Do NOT conclude that the user avoids this sender, channel, or topic, and do NOT emit a respond-vs-ignore (triage) pattern from this record — a rejected draft is not evidence of silence.` }];
      break;
    case "ignored":
    default:
      // Never say "IGNORED" here. That token is the curator's documented cue to
      // mine a genuine non-response into a triage pattern, and this row is not
      // that: it is auto-assigned after a 12h grace, so it mostly means the user
      // did not open the draft in time. It is the highest-volume outcome,
      // which made it the biggest single source of trigger suppression.
      body = [{ text: `The Digital Twin drafted this reply${reactNote} on the user's behalf:\n"${draft}"\nThe user did not act on the approval prompt within the grace window, so it expired undecided. This is a WEAK signal about the draft and NOT a decision by the user: an unopened approval says nothing about whether they wanted to reply. Prefer emitting nothing from this record. Never read it as the user staying silent on this sender, channel or topic, and never emit a respond-vs-ignore (triage) pattern from it.` }];
      break;
  }
  return {
    id: `twin-feedback:${row.id}`,
    type: "mention_reply",
    ts: (row.decidedAt ?? new Date()).toISOString(),
    ...(row.channelId ? { channelId: row.channelId } : {}),
    ...(row.channelName ? { channelName: row.channelName } : {}),
    ...userMemoryText([{ text: `${head}\n` }, ...body]),
  };
}

/**
 * For the daily job: reconcile stale `pending` rows to `ignored`, then return the
 * decided-but-unlearned rows as curator records (with their ids so the caller can
 * mark them learned AFTER a successful curate). Does NOT mark learned itself, so
 * a curation failure never silently drops a signal.
 */
export async function assembleTwinFeedbackRecords(
  userId: string,
): Promise<{ records: UserMemoryRecord[]; ids: string[] }> {
  // 1. Stale pending (no action within the grace window) → ignored.
  const graceCutoff = new Date(Date.now() - IGNORE_GRACE_MS);
  const reconciled = await prisma.twinResponseFeedback.updateMany({
    where: { userId, status: "pending", proposedAt: { lt: graceCutoff } },
    data: { status: "ignored", decidedAt: new Date() },
  });
  if (reconciled.count > 0) {
    log.info("[twin-feedback] reconciled stale pending → ignored", { userId, count: reconciled.count });
  }

  // 2. Decided, not-yet-learned rows.
  const rows = await prisma.twinResponseFeedback.findMany({
    where: {
      userId,
      learnedAt: null,
      status: { in: ["accepted", "accepted_edited", "declined", "ignored"] },
    },
    orderBy: { decidedAt: "asc" },
    take: MAX_FEEDBACK_PER_RUN,
  });
  return { records: rows.map(renderTwinFeedbackRecord), ids: rows.map((r) => r.id) };
}

/** Mark feedback rows as learned so a later daily run doesn't re-distil them. */
export async function markTwinFeedbackLearned(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await prisma.twinResponseFeedback.updateMany({
      where: { id: { in: ids } },
      data: { learnedAt: new Date() },
    });
  } catch (err) {
    log.warn("[twin-feedback] mark-learned failed", { count: ids.length, err: errMsg(err) });
  }
}
