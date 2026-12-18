/**
 * Run-scope tokens for xyne-claw-encryption.
 *
 * claw-auth issues one per run, signed with its service key (typ "xyne-claw-scope+jwt",
 * aud "xyne-claw-encryption"). The encryption service opens or seals data only inside the
 * org / user / agent / conversation the token names, and only for the operations it lists.
 * The runtime carries the token for the run's lifetime; it holds no key.
 *
 * A run's token also lists the stored provider credentials its model calls may use (`creds`,
 * provider-credential-vault.ts) and which platform key its platform model calls use (`plat`):
 * the data plane has the vault open only those. A run in a workspace names it (`ws`): the one
 * start-run looked up for the run (getWorkspaceIdForUser, the agentConfig's workspaceId), so the
 * vault seals an environment's sandbox keys only for a run in that environment's workspace.
 */

import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { signWithServiceKey } from "./service-assertion.js";
import { credentialClaim, type CredentialScope } from "./provider-credential-scope.js";

const log = createLogger("encryption-scope-token");

const ENCRYPTION_SCOPE_TOKEN_TYP = "xyne-claw-scope+jwt";
export const ENCRYPTION_SCOPE_TOKEN_HEADER = "x-claw-scope-token";
const DEFAULT_TTL_SECONDS = 2 * 60 * 60;
/** Matches the encryption service's MAX_SCOPE_TOKEN_LIFETIME_SECONDS default. */
const MAX_TTL_SECONDS = 12 * 60 * 60;
/** Matches the vault's MAX_CREDS (auth.rs). */
export const MAX_RUN_CREDENTIALS = 64;

type EncryptionOperation = "encrypt" | "decrypt";

interface EncryptionScope {
  sessionId: string;
  orgId: string;
  userId: string;
  agentId?: string | undefined;
  conversationId?: string | undefined;
  ops: EncryptionOperation[];
  ttlSeconds?: number | undefined;
  /** Stored credentials the run may use: providers for model calls, MCP connections for tool calls (at most MAX_RUN_CREDENTIALS). */
  creds?: CredentialScope[] | undefined;
  /** The run's platform model calls use the platform's automation key. */
  automation?: boolean | undefined;
  /** The run's workspace, as start-run looked it up for the run; left out when it has none. */
  workspaceId?: string | undefined;
}

export function mintEncryptionScopeToken(scope: EncryptionScope): string {
  if (!scope.sessionId || !scope.orgId || !scope.userId) throw new Error("sessionId, orgId and userId are required");
  if (scope.ops.length === 0) throw new Error("at least one operation is required");
  if ((scope.creds?.length ?? 0) > MAX_RUN_CREDENTIALS) throw new Error(`at most ${MAX_RUN_CREDENTIALS} credentials`);
  const ttl = Math.min(MAX_TTL_SECONDS, Math.max(60, Math.floor(scope.ttlSeconds ?? DEFAULT_TTL_SECONDS)));
  const now = Math.floor(Date.now() / 1000);
  return signWithServiceKey(ENCRYPTION_SCOPE_TOKEN_TYP, {
    iss: "xyne-claw-auth",
    aud: "xyne-claw-encryption",
    iat: now,
    exp: now + ttl,
    jti: randomUUID(),
    sid: scope.sessionId,
    org: scope.orgId,
    sub: scope.userId,
    ...(scope.agentId ? { agt: scope.agentId } : {}),
    ...(scope.conversationId ? { conv: scope.conversationId } : {}),
    ops: [...new Set(scope.ops)],
    ...(scope.creds?.length ? { creds: scope.creds.map(credentialClaim) } : {}),
    ...(scope.automation ? { plat: "automation" } : {}),
    ...(scope.workspaceId ? { ws: scope.workspaceId } : {}),
  });
}

/**
 * The token a run carries to the runtime: the run's own org, user, agent and conversation,
 * encrypt and decrypt, for as long as the run's session token. Undefined when
 * xyne-claw-encryption isn't configured here (CLAW_ENCRYPTION_URL) or claw-auth can't sign.
 */
export function runEncryptionScopeToken(run: Omit<EncryptionScope, "ops">): string | undefined {
  if (!CONFIG.clawEncryptionUrl) return undefined;
  try {
    return mintEncryptionScopeToken({ ...run, ops: ["encrypt", "decrypt"] });
  } catch (err) {
    log.error(`[encryption-scope-token] could not mint for session ${run.sessionId}: ${errMsg(err)}`);
    return undefined;
  }
}

const ENCRYPTION_TRANSFER_TOKEN_TYP = "xyne-claw-transfer+jwt";
/** Matches the encryption service's transfer token cap: one copy operation. */
const TRANSFER_TTL_SECONDS = 10 * 60;

interface EncryptionOwner {
  userId: string;
  agentId?: string | undefined;
  conversationId?: string | undefined;
}

/**
 * Authorise re-sealing one session's data from `from` to `to` (same org): a session cloned
 * into another conversation or user. Only the runtime may use it, and only xyne-claw-encryption
 * ever sees the plaintext. Callers must have checked the target may hold the source's history.
 * Undefined when xyne-claw-encryption isn't configured here or claw-auth can't sign.
 */
export function encryptionTransferToken(orgId: string, from: EncryptionOwner, to: EncryptionOwner): string | undefined {
  if (!CONFIG.clawEncryptionUrl) return undefined;
  if (!orgId || !from.userId || !to.userId) throw new Error("orgId and both userIds are required");
  const side = (o: EncryptionOwner) => ({
    sub: o.userId,
    ...(o.agentId ? { agt: o.agentId } : {}),
    ...(o.conversationId ? { conv: o.conversationId } : {}),
  });
  const now = Math.floor(Date.now() / 1000);
  try {
    return signWithServiceKey(ENCRYPTION_TRANSFER_TOKEN_TYP, {
      iss: "xyne-claw-auth",
      aud: "xyne-claw-encryption",
      iat: now,
      exp: now + TRANSFER_TTL_SECONDS,
      jti: randomUUID(),
      ops: ["reseal"],
      org: orgId,
      from: side(from),
      to: side(to),
    });
  } catch (err) {
    log.error(`[encryption-scope-token] could not mint a transfer token: ${errMsg(err)}`);
    return undefined;
  }
}
