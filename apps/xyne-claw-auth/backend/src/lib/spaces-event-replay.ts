/**
 * Single use for Spaces event tokens (x-spaces-event) and bound delegation
 * tokens (x-spaces-delegation): each jti is accepted once (lib/claim-once.ts).
 */
import { claimOnce, type Claim } from "./claim-once.js";

const EVENT_REPLAY_TTL_SEC = 900;

export function claimEventJti(jti: string, waitMs?: number): Promise<Claim> {
  return claimOnce(`spaces-event-replay:${jti}`, EVENT_REPLAY_TTL_SEC, waitMs);
}

/** The same for delegation tokens (x-spaces-delegation) bound to one request. */
export function claimDelegationJti(jti: string): Promise<Claim> {
  return claimOnce(`spaces-delegation-replay:${jti}`, EVENT_REPLAY_TTL_SEC);
}
