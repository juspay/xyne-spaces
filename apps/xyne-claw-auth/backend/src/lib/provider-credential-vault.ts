/**
 * Provider credentials (the three *_provider_credentials tables) are sealed by the vault
 * (xyne-claw-encryption), not with claw-auth's own key: `encryptedKey` holds the vault's
 * ciphertext, `iv` and `authTag` stay null.
 *
 * Each row is sealed under its owner and a path that names the row, so the vault can read it
 * back from this database itself (the vault's credentials.rs):
 *   user     { org: user's org, user,                path: creds/user/<provider> }
 *   agent    { org: agent's org, user: "agent", agent, path: creds/agent/<provider> }
 *   shared   { org, user: ownerUserId,              path: creds/shared/<id> }
 * A binding row (sharedCredentialId) has no key of its own: it uses its shared row's.
 *
 * What is sealed is how the data plane presents the key, bound to the one URL it may go to, the
 * stored value (an API key, or an OAuth bundle the data plane refreshes) and its kind:
 *   { type: "api-key" | "bearer", value, baseUrl, stored, kind }
 * The data plane seals model keys (credentials/obtain, grant, copy) and opens them: a run's model
 * calls name a credential by handle (credentialHandle), checks and model lists go through
 * credentials/call (provider-credential-verify.ts). claw-auth never opens one; this module only
 * seals MCP connections (mcp-credential-vault.ts) for now.
 */

import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { ENCRYPTION_SCOPE_TOKEN_HEADER, mintEncryptionScopeToken } from "./encryption-scope-token.js";
import { internalFetch } from "./safe-fetch.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import type { CredentialScope } from "./provider-credential-scope.js";

// Callers import scopes and handles from here, next to sealing.
export * from "./provider-credential-scope.js";

const TIMEOUT_MS = 10_000;

/**
 * One vault call as claw-auth, with a short token for the credential's owner. The token is
 * minted per call: one op, 60 seconds, a throwaway session id (no run is involved), and the
 * owner's org, user and agent, so the vault seals or opens only under that owner's scope.
 */
async function vault(path: "/v1/encrypt", scope: CredentialScope, item: Record<string, string>): Promise<Record<string, unknown>> {
  if (!CONFIG.clawEncryptionUrl) throw new Error("provider credentials need the vault (CLAW_ENCRYPTION_URL)");
  const token = mintEncryptionScopeToken({
    sessionId: `cred-${randomUUID()}`,
    orgId: scope.org,
    userId: scope.user,
    agentId: scope.agent,
    ops: ["encrypt"],
    ttlSeconds: 60,
  });
  // The item's scope must match the token's owner; `path` names the row (creds/<kind>/…), so a
  // ciphertext moved to another row or owner doesn't open.
  const vaultScope = { org: scope.org, user: scope.user, ...(scope.agent ? { agent: scope.agent } : {}), path: scope.path };
  // Signed as claw-auth (service assertion); internalFetch refuses any origin not from config.
  const res = await internalFetch(
    `${CONFIG.clawEncryptionUrl}${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", [ENCRYPTION_SCOPE_TOKEN_HEADER]: token, ...serviceAuthHeaders("xyne-claw-encryption", "POST", path) },
      body: JSON.stringify({ items: [{ scope: vaultScope, ...item }] }),
    },
    { timeoutMs: TIMEOUT_MS },
  );
  const body = (await res.json().catch(() => null)) as { items?: Array<Record<string, unknown>>; error?: string } | null;
  // One item sent, one back. The request can fail as a whole (status) or just for the item
  // (its `error`, e.g. a ciphertext that doesn't open under this scope); both throw.
  const out = body?.items?.[0];
  if (!res.ok || !out) throw new Error(`vault ${path} ${res.status}: ${body?.error ?? "no reply"}`);
  if (typeof out["error"] === "string") throw new Error(`vault ${path}: ${out["error"]}`);
  return out;
}

/** Seal `text` under `scope` (an MCP connection's credentials; model keys are sealed by the data plane). */
export async function sealCredentialText(scope: CredentialScope, text: string): Promise<string> {
  const out = await vault("/v1/encrypt", scope, { data: Buffer.from(text).toString("base64") });
  if (typeof out["ciphertext"] !== "string") throw new Error("vault /v1/encrypt: no ciphertext");
  return out["ciphertext"];
}
