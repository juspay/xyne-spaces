/**
 * The xyne-claw-encryption scope token of each run on this pod.
 *
 * claw-auth signs one per run (org, user, agent, conversation, encrypt + decrypt) and sends
 * it with /run. The runtime can't verify it and doesn't need to: only the encryption
 * service accepts it, and only together with this pod's own service assertion. Here it is
 * held by session id until it expires, so the encryption client can send it with each call.
 * It is never written to disk, logged, or handed to tools.
 */

import { z } from "zod";

const id = z.string().min(1);
/** An optional claim: absent when missing, empty or not a string. */
const optionalId = z.string().optional().catch(undefined).transform((v) => v || undefined);
const RunScopeClaims = z.object({ sid: id, sub: id, org: id, agt: optionalId, conv: optionalId, exp: z.number() });
type RunScopeClaims = z.infer<typeof RunScopeClaims>;

const held = new Map<string, { token: string; claims: RunScopeClaims }>();

/** Claims of a scope token, read without verifying (the encryption service verifies). Null if unreadable. */
export function readRunScopeClaims(token: string): RunScopeClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const claims = RunScopeClaims.safeParse(JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8")));
    return claims.success ? claims.data : null;
  } catch {
    return null;
  }
}

function prune(nowSeconds: number): void {
  for (const [sessionId, entry] of held) if (entry.claims.exp <= nowSeconds) held.delete(sessionId);
}

/**
 * Keep a run's token. Refused (false) when it doesn't name this session and user: a
 * mismatch is a dispatch bug, and a token for another run must never be used for this one.
 */
export function holdRunScopeToken(sessionId: string, userId: string, token: string): boolean {
  const claims = readRunScopeClaims(token);
  if (!claims || claims.sid !== sessionId || claims.sub !== userId) return false;
  const now = Math.floor(Date.now() / 1000);
  prune(now);
  if (claims.exp <= now) return false;
  held.set(sessionId, { token, claims });
  return true;
}

/** The run's token and what it covers, while it is valid. */
export function runScopeFor(sessionId: string): { token: string; claims: RunScopeClaims } | undefined {
  const entry = held.get(sessionId);
  if (!entry) return undefined;
  if (entry.claims.exp <= Math.floor(Date.now() / 1000)) {
    held.delete(sessionId);
    return undefined;
  }
  return entry;
}

export function releaseRunScopeToken(sessionId: string): void {
  held.delete(sessionId);
}
