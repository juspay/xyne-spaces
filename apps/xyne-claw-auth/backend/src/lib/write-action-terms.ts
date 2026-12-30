/**
 * What a queued write's signature says besides the action: its own id, until when it can be
 * approved, and the stored connection it was queued on. They travel inside the signature string
 * (`<hmac>.<terms>`, the HMAC covers both), so every card, client and stored copy that keeps the
 * signature keeps them. A write queued before signatures had terms has none.
 */
import { createHash } from "node:crypto";

const DAY_SEC = 24 * 60 * 60;
/** A queued write can be approved for at least 30 days; its use is remembered at least as long as it could be. */
export const WRITE_ACTION_TTL_SEC = 31 * DAY_SEC;

export const WRITE_ACTION_EXPIRED = "This request is older than 30 days, so it can no longer be approved. Ask the agent to do it again.";

export interface WriteActionTerms {
  id: string;
  /** Epoch seconds. */
  exp: number;
  /** EffectiveCredentials.connectionId of the stored row it was queued on. */
  connection?: string;
}

/**
 * `write` is the write's canonical text. The same write asked twice in one run (`sessionId`) gets the
 * same terms, so its signature is the same and claw shows one card (pending-actions.ts): the id
 * names the run and the write, and the expiry is counted from the start of the day.
 */
export function newWriteActionTerms(sessionId: string, write: string, connection?: string): string {
  const terms: WriteActionTerms = {
    id: createHash("sha256").update(JSON.stringify([sessionId, write])).digest("hex"),
    exp: Math.floor(Date.now() / 1000 / DAY_SEC) * DAY_SEC + WRITE_ACTION_TTL_SEC,
    ...(connection ? { connection } : {}),
  };
  return Buffer.from(JSON.stringify(terms)).toString("base64url");
}

/** The encoded terms of a signature, "" when it has none. */
export const encodedTerms = (signature: string): string => signature.split(".").slice(1).join(".");

/** Only meaningful once the signature is verified. */
export function writeActionTerms(signature: string): WriteActionTerms | null {
  try {
    const terms = JSON.parse(Buffer.from(encodedTerms(signature), "base64url").toString("utf8")) as WriteActionTerms;
    return typeof terms.id === "string" && typeof terms.exp === "number" ? terms : null;
  } catch {
    return null;
  }
}

export function writeActionExpired(signature: string): boolean {
  const terms = writeActionTerms(signature);
  return terms !== null && terms.exp * 1000 < Date.now();
}

/** The Redis key one use of a write is claimed under, the same on every surface that approves it. */
export const writeClaimKey = (id: string): string => `flow-action:write:${id}`;
