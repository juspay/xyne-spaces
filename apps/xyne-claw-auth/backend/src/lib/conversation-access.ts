import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import { internalFetch } from "./safe-fetch.js";

const log = createLogger("conversation-access");

const BRANCH_MARKER = "__branch__";

/** Recover the base conversationId from a (possibly branched) PI session id
 *  `${conversationId}__branch__${assistantMsgId}` — the branch suffix is not a
 *  real conversation row, so ownership is checked against the base. */
export function baseConversationId(id: string | undefined | null): string | undefined {
  if (!id) return undefined;
  const i = id.indexOf(BRANCH_MARKER);
  const base = i === -1 ? id : id.slice(0, i);
  const trimmed = base.trim();
  return trimmed || undefined;
}

/**
 * Why this is five values and not three.
 *
 * It used to be `"ok" | "denied" | "unknown"`, and "unknown" meant two very
 * different things: Spaces ANSWERED and said no such conversation (a brand-new
 * one — must pass, or no first turn could ever run), or we never got an answer
 * at all (must NOT pass, if the caller is continuing a conversation it named).
 * Collapsing them made "Spaces is down" indistinguishable from "this is new",
 * which is the gap T-01 names: the thread-access check has to fail closed when
 * Spaces is unreachable.
 *
 * `unconfigured` is kept separate and deliberately passes: a deployment with no
 * Spaces behind it (local dev, self-hosted claw) has no ACL to consult, and
 * failing closed there would stop every run. It is logged, and it is the one
 * remaining way to be in "no check ran" state.
 */
export type ConversationAccessVerdict = "ok" | "denied" | "absent" | "unreachable" | "unconfigured";

/** Verdicts that mean no answer was obtained, as opposed to a negative answer. */
export function isAnswered(verdict: ConversationAccessVerdict): boolean {
  return verdict === "ok" || verdict === "denied" || verdict === "absent";
}

/**
 * Ask Spaces (the ACL owner) whether `userId` may access `conversationId`.
 *
 * Returns what actually happened; the CALLER decides what to do with a missing
 * answer, because that depends on whether it is continuing a conversation
 * somebody named or starting a fresh one.
 */
export async function checkConversationAccess(
  conversationId: string,
  userId: string,
): Promise<ConversationAccessVerdict> {
  if (!CONFIG.spacesInternalUrl) return "unconfigured";
  try {
    const url = `${CONFIG.spacesInternalUrl}/api/internal/conversation-access`;
    const res = await internalFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...serviceAuthHeaders("xyne-spaces", "POST", url),
      },
      body: JSON.stringify({ conversationId, userId }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      log.warn(`[conversation-access] spaces returned ${res.status} convId=${conversationId}`);
      return "unreachable";
    }
    const data = (await res.json()) as { exists?: boolean; canAccess?: boolean };
    // Spaces answered. "No such conversation" is an ANSWER, not a failure.
    if (!data.exists) return "absent";
    return data.canAccess ? "ok" : "denied";
  } catch (err) {
    log.warn(`[conversation-access] spaces call failed convId=${conversationId} err=${errMsg(err)}`);
    return "unreachable";
  }
}

/**
 * Returns an error string when the authenticated user may NOT access one of the
 * supplied conversation ids, else null. A "denied" verdict from any id always
 * fails; `absent` (brand-new conversation) and `unconfigured` always pass.
 *
 * `failClosed` decides the remaining case — Spaces was configured but gave no
 * answer. Off by default so every caller keeps the behaviour it has today;
 * the run-start path turns it ON, because T-01 requires that continuing a
 * conversation someone NAMED cannot proceed on an unverified ACL. A caller that
 * minted its own fresh conversation has nothing to check and passes nothing in.
 *
 * Callers must gate this on the interactive-user path only — skip for S2S,
 * automation/scheduled, service-token and callers with no authenticated user.
 */
export async function conversationAccessError(
  userId: string,
  conversationIds: ReadonlyArray<string | undefined | null>,
  opts: { failClosed?: boolean } = {},
): Promise<string | null> {
  const seen = new Set<string>();
  for (const raw of conversationIds) {
    const base = baseConversationId(raw);
    if (!base || seen.has(base)) continue;
    seen.add(base);
    const verdict = await checkConversationAccess(base, userId);
    if (verdict === "denied") {
      return "You don't have access to that conversation";
    }
    if (verdict === "unreachable" && opts.failClosed) {
      // Deliberately not "you don't have access": we do not know that. What we
      // know is that nobody could tell us, and this caller named an existing
      // conversation, so proceeding would be a guess.
      log.warn(`[conversation-access] failing closed: no answer for convId=${base} userId=${userId}`);
      return "Could not verify access to that conversation — please try again";
    }
  }
  return null;
}
