/**
 * A finished turn, read from where it is stored. What a pod hears of another pod's run comes over
 * pub/sub (channel-events.ts), which can miss a message: a stream that waits for one also looks here.
 */
import type { AssistantPart } from "./chat-run-record.js";
import { errMsg } from "./errors.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { chatMessageRepository } from "../repositories/chatMessageRepository.js";
import { userIdFilter } from "../repositories/userIdFilter.js";
import { revealForDelivery } from "./reveal-answer.js";

const log = createLogger("stored-turn");

export const LOOK_EVERY_MS = 15_000;
/** The row is finished before its files and cards are sent, so a waiting stream leaves them this many looks. */
const LOOKS_BEFORE_TAKING = 4;
const LOOKS_BEFORE_ENDED = 2;

export interface StoredTurn {
  content: string;
  status: "completed" | "failed" | "cancelled";
  parts: AssistantPart[] | null;
  pendingActions?: Array<Record<string, unknown>>;
}

const statusOf = (status: string): StoredTurn["status"] => (status === "completed" || status === "cancelled" ? status : "failed");

async function finished(messageId: string): Promise<boolean> {
  const row = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { status: true } });
  return row !== null && row.status !== "running";
}

/** The turn answer row `messageId` holds, as run `sessionId` delivers it; null while it runs, or when it is gone. */
async function storedTurn(messageId: string, sessionId: string): Promise<StoredTurn | null> {
  const row = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { content: true, status: true, parts: true, pendingActions: true } });
  if (!row || row.status === "running") return null;
  const stored = { result: row.content, parts: row.parts, pendingActions: row.pendingActions };
  const shown = await revealForDelivery(sessionId, stored).catch((err) => {
    log.warn(`stored turn sent as it is stored: ${errMsg(err)}`);
    return stored;
  });
  return {
    content: shown.result,
    status: statusOf(row.status),
    parts: Array.isArray(shown.parts) ? (shown.parts as unknown as AssistantPart[]) : null,
    ...(Array.isArray(shown.pendingActions) && shown.pendingActions.length ? { pendingActions: shown.pendingActions as Array<Record<string, unknown>> } : {}),
  };
}

/** Runs `look` every LOOK_EVERY_MS while `wanted`, one at a time. */
function everyLook(wanted: () => boolean, look: () => Promise<void>): () => void {
  let looking = false;
  const timer = setInterval(() => {
    if (!wanted()) return clearInterval(timer);
    if (looking) return;
    looking = true;
    look()
      .catch((err) => log.warn(`look failed: ${errMsg(err)}`))
      .finally(() => (looking = false));
  }, LOOK_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Gives `take` the stored turn if the stream is still `waiting` for its result some looks after the
 * row was finished: the message that carries the result has more in it, and comes first.
 */
export function whenStored(turn: { messageId: string; sessionId: string }, waiting: () => boolean, take: (turn: StoredTurn) => void): void {
  let looks = 0;
  everyLook(waiting, async () => {
    looks = (await finished(turn.messageId)) ? looks + 1 : 0;
    if (looks < LOOKS_BEFORE_TAKING) return;
    const stored = await storedTurn(turn.messageId, turn.sessionId);
    if (stored && waiting()) take(stored);
  });
}

/** Finishes the turn's answer row with `result`, unless it already is: then what it holds is the result. */
export async function finishTurn<T extends { content: string; status: string }>(turn: { messageId: string; sessionId: string }, result: T): Promise<T | StoredTurn> {
  if (await chatMessageRepository.finishRunning(turn.messageId, { content: result.content, status: result.status })) return result;
  return (await storedTurn(turn.messageId, turn.sessionId)) ?? result;
}

/** What says a turn is running. A card can change long after its turn. */
const RUNNING = new Set(["label", "invocation", "delta"]);

/**
 * For a viewer of a conversation's live events: `ended` is called when an agent's turn it saw
 * running no longer runs and it heard no `done` of it.
 */
export function watchTurns(
  of: { conversationId: string; agentSlug: string; userIds: string[] },
  ended: (agentSlug: string, status: StoredTurn["status"]) => void,
): { running: (agentSlug: string) => void; heard: (event: { type: string; agentSlug?: string | undefined }) => void; stop: () => void } {
  // Each agent seen running, with how many looks in a row found no turn of it. News of it makes a new entry.
  const seen = new Map<string, { looks: number }>();
  const runs = async (where: object): Promise<boolean> =>
    !!(await prisma.chatMessage.findFirst({ where: { ...where, role: "assistant", status: "running" }, select: { id: true } })) ||
    !!(await prisma.agentRun.findFirst({ where: { ...where, status: "running", completedAt: null }, select: { id: true } }));
  const stop = everyLook(() => true, async () => {
    for (const [agentSlug, entry] of [...seen]) {
      const where = { conversationId: of.conversationId, agentSlug, ...userIdFilter(of.userIds) };
      entry.looks = (await runs(where)) ? 0 : entry.looks + 1;
      if (entry.looks < LOOKS_BEFORE_ENDED) continue;
      const last = await prisma.chatMessage.findFirst({ where: { ...where, role: "assistant" }, orderBy: { createdAt: "desc" }, select: { status: true } });
      // Its `done` or a new turn came while we read.
      if (seen.get(agentSlug) !== entry || last?.status === "running") continue;
      seen.delete(agentSlug);
      ended(agentSlug, statusOf(last?.status ?? "completed"));
    }
  });
  const running = (agentSlug: string): void => void seen.set(agentSlug, { looks: 0 });
  return {
    running,
    heard: ({ type, agentSlug = of.agentSlug }) => {
      if (type === "done") seen.delete(agentSlug);
      else if (RUNNING.has(type)) running(agentSlug);
    },
    stop,
  };
}
