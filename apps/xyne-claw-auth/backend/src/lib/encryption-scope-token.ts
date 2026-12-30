/**
 * Run-scope tokens for xyne-claw-encryption.
 *
 * claw-auth issues one per run, signed with its service key (typ "xyne-claw-scope+jwt",
 * aud "xyne-claw-encryption"). The encryption service opens or seals data only inside the
 * org / user / agent / conversation the token names, and only for the operations it lists.
 * The runtime carries the token for the run's lifetime; it holds no key.
 *
 * A run's token also lists the stored provider credentials its model calls may use (`creds`,
 * provider-credential-scope.ts) and which platform key its platform model calls use (`plat`):
 * the data plane has the vault open only those.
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
  });
}

/**
 * The org, user, agent and conversation a run's scope token names: the agent's org, Claw's
 * canonical user, the agent's id. A browser seals a chat turn's text bound to these (GET
 * /agent-chat/:slug/task-intake answers them from here), so start-run and that route name them
 * through this one function.
 */
export function runScopeOwner(
  agent: { id: string; orgId: string },
  userId: string,
  conversationId?: string | undefined,
): { orgId: string; userId: string; agentId: string; conversationId?: string } {
  return { orgId: agent.orgId, userId, agentId: agent.id, ...(conversationId ? { conversationId } : {}) };
}

/** A token that names only who asks the data plane, for which agent and conversation: something a person signed outside a run (a command, a session's copy). */
export function signedRequestScopeToken(agent: { id: string; orgId: string }, userId: string, conversationId: string): string {
  return mintEncryptionScopeToken({ sessionId: `signed-${randomUUID()}`, ...runScopeOwner(agent, userId, conversationId), ops: ["encrypt"], ttlSeconds: 60 });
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

/**
 * Authorise re-sealing one session's data from conversation `from` to `to` of the same user and
 * agent (a fork): the vault and the data plane refuse any other pair. Only the runtime and the
 * data plane may use it, and only xyne-claw-encryption ever sees the plaintext. Undefined when
 * xyne-claw-encryption isn't configured here or claw-auth can't sign.
 */
export function encryptionTransferToken(orgId: string, owner: { userId: string; agentId: string }, from: string, to: string): string | undefined {
  if (!CONFIG.clawEncryptionUrl) return undefined;
  if (!orgId || !owner.userId) throw new Error("orgId and userId are required");
  const side = (conv: string) => ({ sub: owner.userId, agt: owner.agentId, conv });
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
