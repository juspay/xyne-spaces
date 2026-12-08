/**
 * Durable AgentRun bookkeeping for the interactive chat surfaces. The run id is
 * minted BEFORE dispatch and the row written before the wire, so a run that
 * never starts can still be seen, reported and reaped (the old post-dispatch
 * insert left placeholders "running" forever when anything failed in between).
 *
 * Caller contract: mintChatSessionId() goes in the dispatch body AND to
 * beginChatRun (AWAIT it); failChatRun() on every exit path before a terminal
 * callback; discardChatRun() only when another run owns the turn.
 */
import { randomUUID } from "node:crypto";
import { buildFollowUpConversationHistory } from "./follow-up-suggestions.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { redisService } from "../redis.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";

const log = createLogger("chat-run-record");

export interface BeginChatRunInput {
  sessionId: string;
  userId: string;
  agentSlug: string;
  orgId: string;
  task: string;
  conversationId: string;
  /**
   * How the run was triggered, for the AgentRun row. Defaults to "chat", which
   * is what the two interactive surfaces are. Artifact-app runs pass "app" so
   * the Agent Control Center can still tell them apart — the POINT of sharing
   * this function is one ordering and one failure policy, not one label.
   */
  triggerSource?: Parameters<typeof agentRunRepository.start>[0]["triggerSource"] | undefined;
  /** Attribution the caller needs to trace the run back to what issued it. */
  metadata?: Record<string, unknown> | undefined;
  fastMode?: boolean | undefined;
}

/** Mint the session id for a chat turn. Must satisfy prepareRun's
 *  `/^[A-Za-z0-9_-]{1,128}$/` guard for internal runs, which a UUID does. */
export function mintChatSessionId(): string {
  return randomUUID();
}

function publishCc(event: Record<string, unknown>): void {
  redisService
    .getConnection()
    .publish("cc:events", JSON.stringify(event))
    .catch(() => {});
}

/**
 * Insert the run row for a chat turn, before dispatch.
 *
 * Deliberately NOT fire-and-forget: this used to be
 * `.catch((e) => log.warn(...))` at every call site, which made a lost run row
 * indistinguishable from no traffic at all. Callers await it and abort the turn
 * if it throws — telling the user their message failed is strictly better than
 * silently running a turn nothing will ever record.
 */
export async function beginChatRun(input: BeginChatRunInput): Promise<void> {
  await agentRunRepository.start({
    sessionId: input.sessionId,
    userId: input.userId,
    agentSlug: input.agentSlug,
    orgId: input.orgId,
    triggerSource: input.triggerSource ?? "chat",
    task: input.task,
    conversationId: input.conversationId,
    ...(input.metadata ? { metadata: input.metadata } : {}),
    ...(typeof input.fastMode === "boolean" ? { fastMode: input.fastMode } : {}),
  });
  publishCc({ type: "agent_start", sessionId: input.sessionId, agentSlug: input.agentSlug });
}

/**
 * Mark a pre-created run failed because the turn never reached (or never
 * returned from) the agent. Safe to call on a session that was never inserted —
 * finalize is an updateMany under the hood, so a missing row is a no-op.
 */
/**
 * The turn's ChatMessage rows, created BEFORE dispatch so the canonical
 * run-start owns the whole persistence lifecycle (T-01: the ids are minted
 * server-side). The run row is NOT created here — that stays beginChatRun's
 * job, so a messageless caller still has exactly one way to record a run.
 */
export interface ChatTurnMessages {
  /** Absent on a regenerate: the turn reuses the existing user message. */
  userMessageId: string | undefined;
  assistantMessageId: string;
  /** Set when the turn runs on a branched PI session; rides the dispatch. */
  piSessionConversationId: string | undefined;
  isRegenerate: boolean;
  /** The selected path's turns for follow-up generation (run-stream.ts:1406). */
  followUpConversationHistory: Array<{ role: "user" | "assistant"; content: string }>;
}

export interface ChatTurnBranching {
  isRegenerate: boolean;
  isEditUserMessage: boolean;
  parentUserMessageId: string | undefined;
  parentAssistantMessageId: string | undefined;
  editedUserMessageId: string | undefined;
}

export type PersistChatTurnResult =
  | ({ ok: true } & ChatTurnMessages)
  | { ok: false; status: number; error: string };

export async function persistChatTurn(input: {
  conversationId: string;
  agentSlug: string;
  userId: string;
  orgId: string;
  text: string;
  /** Persisted onto the user row; folder stickiness and chips read it back. */
  attachedContext?: unknown;
  branching?: ChatTurnBranching | undefined;
}): Promise<PersistChatTurnResult> {
  // The three turn shapes, transplanted from run-stream.ts:822-1101:
  // regenerate (no new user row; assistant branches off the existing user, PI
  // session cloned to before that turn), edit-user (a sibling user row under
  // the same assistant parent), and normal send. One difference on purpose:
  // legacy warned-and-continued when a row could not be written; this path
  // fails the turn, because the v2 contract answers with the ids.
  const b = input.branching;
  const { branchPiConversationId, piSessionStoreKey, resolvePiConversationIdForPath, cloneBranchSession } =
    await import("../routes/lib/branching.js");

  const existingRows = await chatMessageRepository.findByConversation(input.conversationId).catch(() => []);
  const existingMessages = existingRows.map((m) => ({
    id: m.id,
    role: m.role,
    parentId: (m as { parentId?: string | null }).parentId ?? null,
    createdAt: m.createdAt,
  }));

  let assistantParentId: string | null = null;
  let userMessageId: string | undefined;
  let followUpHistoryLeafId: string | null = null;
  let piConversationId: string = input.conversationId;
  let cloneSourcePiConversationId: string | null = null;
  let cloneOwnerSlug: string | null = null;
  const attachedContextData =
    Array.isArray(input.attachedContext) && input.attachedContext.length > 0
      ? { attachedContext: input.attachedContext }
      : {};

  if (b?.isRegenerate && b.parentUserMessageId) {
    let resolvedParentUserMessageId = b.parentUserMessageId;
    const userMsgRow = existingMessages.find((m) => m.id === b.parentUserMessageId && m.role === "user");
    if (!userMsgRow) {
      // The client may hold an optimistic id from an errored turn; the row IS
      // persisted, so fall back to the latest user message (run-stream.ts:876).
      const agentMsgs = await chatMessageRepository
        .findByConversationAndAgent(input.conversationId, input.agentSlug)
        .catch(() => []);
      const latestUser = [...agentMsgs].reverse().find((m) => m.role === "user");
      if (!latestUser) {
        return { ok: false, status: 400, error: "Invalid parentUserMessageId for regenerate" };
      }
      resolvedParentUserMessageId = latestUser.id;
      log.warn(
        `[chat-run-record] regenerate parent ${b.parentUserMessageId} not persisted; using latest user ${latestUser.id}`,
      );
    }
    assistantParentId = resolvedParentUserMessageId;
    followUpHistoryLeafId =
      existingMessages.find((message) => message.id === resolvedParentUserMessageId)?.parentId ?? null;
    const existingAssistantId =
      b.parentAssistantMessageId &&
      existingMessages.some(
        (m) => m.id === b.parentAssistantMessageId && m.role === "assistant" && m.parentId === resolvedParentUserMessageId,
      )
        ? b.parentAssistantMessageId
        : null;
    cloneSourcePiConversationId = resolvePiConversationIdForPath(
      existingMessages,
      existingAssistantId ?? resolvedParentUserMessageId,
      input.conversationId,
    );
    cloneOwnerSlug =
      existingRows.find((m) => m.id === (existingAssistantId ?? resolvedParentUserMessageId))?.agentSlug ?? null;
  } else if (b?.isEditUserMessage && b.editedUserMessageId) {
    const requestedParent = b.parentAssistantMessageId
      ? existingMessages.find((m) => m.id === b.parentAssistantMessageId && m.role === "assistant")
      : undefined;
    const editedUserMsg = existingMessages.find((m) => m.id === b.editedUserMessageId && m.role === "user");
    if (!editedUserMsg || (editedUserMsg.parentId ?? null) !== (requestedParent?.id ?? null)) {
      return { ok: false, status: 400, error: "Invalid edited user branch" };
    }
    cloneSourcePiConversationId = resolvePiConversationIdForPath(
      existingMessages,
      b.editedUserMessageId,
      input.conversationId,
    );
    cloneOwnerSlug = existingRows.find((m) => m.id === b.editedUserMessageId)?.agentSlug ?? null;
    followUpHistoryLeafId = requestedParent?.id ?? null;
    const userMsg = await chatMessageRepository.create({
      conversationId: input.conversationId,
      agentSlug: input.agentSlug,
      userId: input.userId,
      role: "user",
      content: input.text,
      status: "completed",
      parentId: requestedParent?.id ?? null,
      orgId: input.orgId,
      ...attachedContextData,
    });
    userMessageId = userMsg.id;
    assistantParentId = userMsg.id;
  } else {
    const requestedParent = b?.parentAssistantMessageId
      ? existingMessages.find((m) => m.id === b.parentAssistantMessageId && m.role === "assistant")
      : undefined;
    const lastAssistantMsg = [...existingMessages].reverse().find((m) => m.role === "assistant");
    const userParentId = requestedParent?.id ?? lastAssistantMsg?.id ?? null;
    followUpHistoryLeafId = existingRows.some(
      (message) => message.id === userParentId && message.agentSlug === input.agentSlug,
    )
      ? userParentId
      : [...existingRows].reverse().find(
          (message) => message.role === "assistant" && message.agentSlug === input.agentSlug,
        )?.id ?? null;
    piConversationId = resolvePiConversationIdForPath(existingMessages, userParentId, input.conversationId);
    const userMsg = await chatMessageRepository.create({
      conversationId: input.conversationId,
      agentSlug: input.agentSlug,
      userId: input.userId,
      role: "user",
      content: input.text,
      status: "completed",
      parentId: userParentId,
      orgId: input.orgId,
      ...attachedContextData,
    });
    userMessageId = userMsg.id;
    assistantParentId = userMsg.id;
  }

  const assistantMsg = await chatMessageRepository.create({
    conversationId: input.conversationId,
    agentSlug: input.agentSlug,
    userId: input.userId,
    role: "assistant",
    content: "",
    status: "running",
    parentId: assistantParentId,
    orgId: input.orgId,
  });

  // Branched PI session. A branch turn owned by ANOTHER agent has no session of
  // this agent to clone — it starts fresh (run-stream.ts:1062).
  if (cloneSourcePiConversationId && cloneOwnerSlug && cloneOwnerSlug !== input.agentSlug) {
    piConversationId = branchPiConversationId(input.conversationId, assistantMsg.id);
  } else if (cloneSourcePiConversationId) {
    piConversationId = branchPiConversationId(input.conversationId, assistantMsg.id);
    const cloneRes = await cloneBranchSession({
      sourceConversationId: piSessionStoreKey(cloneSourcePiConversationId, input.agentSlug),
      targetConversationId: piSessionStoreKey(piConversationId, input.agentSlug),
      branchMode: "beforeLastUser",
    }).catch((err: unknown) => {
      log.warn(`[chat-run-record] branch clone threw: ${errMsg(err)}`);
      return { success: false } as const;
    });
    if (!(cloneRes as { success?: boolean }).success) {
      log.warn(`[chat-run-record] branch clone failed conv=${input.conversationId} — branch starts fresh`);
    }
  }

  return {
    ok: true,
    userMessageId,
    assistantMessageId: assistantMsg.id,
    piSessionConversationId: piConversationId !== input.conversationId ? piConversationId : undefined,
    isRegenerate: Boolean(b?.isRegenerate && b.parentUserMessageId),
    followUpConversationHistory: buildFollowUpConversationHistory(
      existingRows.map((message) => ({
        id: message.id,
        parentId: (message as { parentId?: string | null }).parentId ?? null,
        role: message.role,
        content: message.content,
        agentSlug: message.agentSlug,
      })),
      followUpHistoryLeafId,
      input.agentSlug,
    ),
  };
}

/**
 * Close a turn that never reached (or never returned from) the agent: the run
 * row is failed AND the assistant placeholder stops saying "running". Half of
 * this used to be easy to forget — a refused dispatch that failed only the run
 * left the placeholder spinning forever.
 */
export async function failChatTurn(sessionId: string, assistantMessageId: string | undefined, error: unknown): Promise<void> {
  await failChatRun(sessionId, error);
  if (!assistantMessageId) return;
  const message = typeof error === "string" ? error : errMsg(error);
  await chatMessageRepository
    .update(assistantMessageId, { content: message.slice(0, 2000), status: "failed" })
    .catch((err) => log.warn(`[chat-run-record] placeholder ${assistantMessageId} not failed: ${errMsg(err)}`));
}

export async function failChatRun(sessionId: string, error: unknown): Promise<void> {
  try {
    const message = typeof error === "string" ? error : errMsg(error);
    // Guarded on status "running": a late failure path (the outer catch firing
    // after the result callback already landed) must not flip a completed run.
    const closed = await agentRunRepository.failIfRunning(sessionId, message);
    if (closed === 0) return;
    log.info(`[chat-run-record] closed un-dispatched run ${sessionId}: ${message.slice(0, 200)}`);
    publishCc({ type: "agent_done", sessionId, status: "failed" });
  } catch (err) {
    log.warn(`[chat-run-record] failChatRun(${sessionId}) failed: ${errMsg(err)}`);
  }
}

/**
 * Drop a pre-created run row entirely.
 *
 * Only for the deferred / lock-skip case: claw refused this dispatch because
 * another worker already owns the conversation, and THAT run has its own row and
 * will deliver the answer. Recording this one as "failed" would invent a failed
 * run for every duplicate dispatch and make the agent look far less reliable
 * than it is.
 */
export async function discardChatRun(sessionId: string): Promise<void> {
  try {
    await agentRunRepository.deleteBySessionId(sessionId);
    publishCc({ type: "agent_done", sessionId, status: "cancelled" });
  } catch (err) {
    log.warn(`[chat-run-record] discardChatRun(${sessionId}) failed: ${errMsg(err)}`);
  }
}

// ── Turn parts ──────────────────────────────────────────────────────────────
//
// An assistant turn as ordered parts — thinking, text and tool calls in the
// order the agent produced them — stored on ChatMessage.parts. claw builds them
// (apps/xyne-claw/src/turn-parts.ts); this side folds the live stream into them
// (the placeholder's partial parts and the /live snapshot) and stores the final
// ones. The dashboard folds the same stream with its own copy
// (packages/shared/src/ai/assistantParts.ts): change the shape or the fold in
// all three together.

export interface AssistantReasoningPart {
  type: "reasoning";
  id: string;
  text: string;
  /** ISO time the thinking started / ended — "Thought for Ns". */
  startedAt?: string;
  endedAt?: string;
}

export interface AssistantTextPart {
  type: "text";
  id: string;
  text: string;
  /** A draft the agent was asked to rewrite; kept for the record, never shown. */
  superseded?: true;
}

export interface AssistantToolPart {
  type: "tool";
  /** The invocation's toolCallId; the invocation itself stays on the AgentRun. */
  id: string;
}

export type AssistantPart = AssistantReasoningPart | AssistantTextPart | AssistantToolPart;

/** Thinking that is still open ends where the next part starts. */
function closeOpenReasoning(parts: AssistantPart[], at: string | undefined): AssistantPart[] {
  if (!at) return parts;
  const last = parts[parts.length - 1];
  if (last?.type !== "reasoning" || last.endedAt) return parts;
  return [...parts.slice(0, -1), { ...last, endedAt: at }];
}

/** Append a streamed thinking/text delta to the part it belongs to (`partId`
 *  from claw), or start one. Without a `partId` (an older claw) a new part
 *  starts whenever the type changes. Never mutates its input. */
export function applyPartDelta(
  parts: AssistantPart[],
  change: { type: "reasoning" | "text"; partId?: string | undefined; delta: string; at?: string | undefined },
): AssistantPart[] {
  if (!change.delta) return parts;
  const { type, partId, delta, at } = change;
  const index = partId ? parts.findIndex((part) => part.id === partId && part.type === type) : parts.length - 1;
  const target = index >= 0 ? parts[index] : undefined;
  if (target && target.type === type) {
    const next = parts.slice();
    next[index] = { ...target, text: target.text + delta };
    return next;
  }
  const id = partId ?? `${type}-${parts.length}`;
  const created: AssistantPart =
    type === "reasoning" ? { type, id, text: delta, ...(at ? { startedAt: at } : {}) } : { type, id, text: delta };
  return [...closeOpenReasoning(parts, at), created];
}

/** Record a tool call's place in the turn. Only top-level calls are parts; a
 *  subagent's calls nest under their parent through `parentToolCallId`. */
export function applyToolPart(
  parts: AssistantPart[],
  invocation: { toolCallId?: string | null; parentToolCallId?: string | null },
  at?: string,
): AssistantPart[] {
  const id = invocation.toolCallId;
  if (!id || invocation.parentToolCallId) return parts;
  if (parts.some((part) => part.type === "tool" && part.id === id)) return parts;
  return [...closeOpenReasoning(parts, at), { type: "tool", id }];
}

/** Every thinking block of the turn as one string — what the single
 *  `reasoning` field held before parts existed. */
export function reasoningText(parts: AssistantPart[]): string {
  return parts
    .filter((part): part is AssistantReasoningPart => part.type === "reasoning")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A finished turn's parts, lined up with the answer actually stored. What
 * claw-auth adds after the model's answer (a citations section) goes onto the
 * last visible text part, so the timeline ends in exactly the stored answer.
 * Null when the stored answer does not extend the model's (it was replaced,
 * e.g. by an error notice): the message then renders from its answer alone.
 */
export function alignPartsWithAnswer(
  parts: AssistantPart[],
  modelAnswer: string,
  storedAnswer: string,
): AssistantPart[] | null {
  if (storedAnswer === modelAnswer) return parts;
  if (!storedAnswer.startsWith(modelAnswer)) return null;
  const suffix = storedAnswer.slice(modelAnswer.length);
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    if (part.type === "text" && !part.superseded) {
      const next = parts.slice();
      next[i] = { ...part, text: part.text + suffix };
      return next;
    }
  }
  return [...parts, { type: "text", id: "final", text: storedAnswer }];
}

const MAX_PARTS = 2000;

/** Keep only well-formed parts — for parts read back from storage or the
 *  wire. Null when there are none. */
export function normalizeAssistantParts(value: unknown): AssistantPart[] | null {
  if (!Array.isArray(value)) return null;
  const parts: AssistantPart[] = [];
  for (const raw of value.slice(0, MAX_PARTS)) {
    if (!raw || typeof raw !== "object") continue;
    const part = raw as Record<string, unknown>;
    const id = typeof part["id"] === "string" ? part["id"] : null;
    if (!id) continue;
    if (part["type"] === "tool") {
      parts.push({ type: "tool", id });
    } else if (part["type"] === "text" && typeof part["text"] === "string") {
      parts.push({ type: "text", id, text: part["text"], ...(part["superseded"] === true ? { superseded: true as const } : {}) });
    } else if (part["type"] === "reasoning" && typeof part["text"] === "string") {
      const startedAt = typeof part["startedAt"] === "string" ? part["startedAt"] : undefined;
      const endedAt = typeof part["endedAt"] === "string" ? part["endedAt"] : undefined;
      parts.push({ type: "reasoning", id, text: part["text"], ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}) });
    }
  }
  return parts.length > 0 ? parts : null;
}

/**
 * What a finished turn stores besides its answer.
 *
 * A completed run whose claw sent `parts` stores them — lined up so the last
 * text part ends in exactly the stored answer — and no separate `reasoning`
 * (readers fill it from the parts). Anything else (a failure, a stop, an older
 * claw pod, a local-harness run) stores no parts and the run's whole thinking
 * as `reasoning`: from the callback, else from the parts the live stream
 * accumulated on the placeholder. That renders exactly as such turns always did.
 */
export async function finalTurnFields(args: {
  status: "completed" | "failed" | "cancelled";
  /** The model's answer as claw delivered it. */
  modelAnswer: string;
  /** The answer being stored (claw-auth may append to it). */
  storedAnswer: string;
  callbackParts: unknown;
  callbackReasoning: unknown;
  assistantMessageId?: string | undefined;
}): Promise<{ parts: AssistantPart[] | null; reasoning?: string }> {
  const parts = args.status === "completed" ? normalizeAssistantParts(args.callbackParts) : null;
  const aligned = parts ? alignPartsWithAnswer(parts, args.modelAnswer, args.storedAnswer) : null;
  if (aligned) return { parts: aligned };

  let reasoning = typeof args.callbackReasoning === "string" ? args.callbackReasoning.trim() : "";
  if (!reasoning && args.assistantMessageId) {
    const partial = normalizeAssistantParts(
      await chatMessageRepository.partialParts(args.assistantMessageId).catch(() => null),
    );
    if (partial) reasoning = reasoningText(partial);
  }
  return { parts: null, ...(reasoning ? { reasoning } : {}) };
}