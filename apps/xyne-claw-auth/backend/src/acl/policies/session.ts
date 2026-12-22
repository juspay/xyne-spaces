/**
 * Callbacks from a run (its progress and its result): a run may report only on itself.
 *
 *   guard(session.RUN_SESSION_BODY)
 *   → own(p, "session-1")   is the calling run this same session?
 */
import type { GuardSpec } from "../guard.js";
import type { Principal } from "../principal.js";

/** Is the calling run this session? Its token names the session it belongs to. */
export function own(p: Principal, sessionId: string): boolean {
  return p.kind === "run" && p.sessionId === sessionId;
}

/** The guard for a callback that sends its session id in the body, as most do. The id is required. */
export const RUN_SESSION_BODY = { who: ["run"], body: { sessionId: own }, required: ["sessionId"] } as const satisfies GuardSpec;
