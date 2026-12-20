/**
 * Run sessions named by a runtime callback: a run acts only on its own session.
 *
 *   own   the run's session token names this session id
 */
import type { Principal } from "../principal.js";

export function own(p: Principal, sessionId: string): boolean {
  return p.kind === "run" && p.sessionId === sessionId;
}
