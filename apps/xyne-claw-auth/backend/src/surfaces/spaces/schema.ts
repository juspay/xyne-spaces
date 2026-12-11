/**
 *
 * Human explanation of this file :
 *
 * The shape of a run request coming from the Spaces surface, and the fields it
 * is NOT allowed to contain.
 *
 * IDENTITY_FIELDS    -> who the run is for (userId, orgId, workspaceId, ...)
 * TRUST_BEARING_FIELDS -> fields that change what the server trusts
 * rejectIdentityFields -> refuse a body that carries identity
 * stripIdentityFields  -> remove it before the body goes any further
 *
 * Why both reject AND strip, when either alone would do : they answer
 * different questions. Rejecting is for our own code — a dispatch body that
 * still carries `userId` means a caller is trying to pass identity through the
 * body, which is a bug we want to see loudly rather than paper over. Stripping
 * is the belt to that braces: even if something slips through, the field never
 * reaches the run layer, which takes identity as an explicit argument instead.
 *
 */

export const IDENTITY_FIELDS = [
  "userId",
  "userName",
  "userEmail",
  "orgId",
  "workspaceId",
  "spacesUserId",
  "senderId",
] as const;

export const TRUST_BEARING_FIELDS = [
  "providerConfigs",
  "agentConfig",
  "callbackUrl",
  "progressUrl",
  "eventType",
  "triggerSource",
  "sessionToken",
] as const;

export interface SpacesRunDispatch {
  sessionId: string;
  agentSlug: string;
  conversationId: string;
  task: string;
  body: Record<string, unknown>;
}

export type SpacesSchemaResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; error: string; offending: string[] };

export function rejectIdentityFields(body: Record<string, unknown>): SpacesSchemaResult {
  const offending = IDENTITY_FIELDS.filter((key) => body[key] !== undefined);
  if (offending.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `identity fields are not accepted on the dispatch body: ${offending.join(", ")}`,
      offending: [...offending],
    };
  }
  return { ok: true, body };
}

export function stripIdentityFields(body: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if ((IDENTITY_FIELDS as readonly string[]).includes(key)) continue;
    next[key] = value;
  }
  return next;
}
