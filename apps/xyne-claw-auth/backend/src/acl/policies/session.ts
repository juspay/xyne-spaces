/**
 * Run sessions named by a runtime callback: a run acts only on its own session.
 *
 *   own              the run's session token names this session id
 *   RUN_SESSION_BODY a run's callback naming its own session in the body (a result or progress post)
 */
import type { GuardSpec } from "../guard.js";
import type { Principal } from "../principal.js";

export function own(p: Principal, sessionId: string): boolean {
  return p.kind === "run" && p.sessionId === sessionId;
}

export const RUN_SESSION_BODY = { who: ["run"], body: { sessionId: own }, required: ["sessionId"] } as const satisfies GuardSpec;
