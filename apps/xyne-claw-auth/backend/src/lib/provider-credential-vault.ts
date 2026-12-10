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
 * What is sealed is how the data plane presents the key, bound to the one URL it may go to,
 * plus what claw-auth stored (an API key, or an OAuth bundle it refreshes):
 *   { type: "api-key" | "bearer", value, baseUrl, stored }
 * A run's model calls name a credential by handle (credentialHandle); the data plane asks the
 * vault to open it, for a credential the run's token lists. claw-auth opens one itself only to
 * use it here (refresh, verify, list models).
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { ENCRYPTION_SCOPE_TOKEN_HEADER, mintEncryptionScopeToken } from "./encryption-scope-token.js";
import { bearerOf, presentsAs, providerBaseUrl } from "./providers.js";
import { internalFetch } from "./safe-fetch.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import type { CredentialFields, CredentialScope } from "./provider-credential-scope.js";

// Callers import scopes, handles and bearerOf from here, next to sealing and opening.
export * from "./provider-credential-scope.js";
export { bearerOf } from "./providers.js";

/** The row's columns that decide how its key is presented; both are sealed with the key. */
interface Presentation {
  baseUrl?: string | null | undefined;
  authType?: string | null | undefined;
}

/**
 * What is sealed for `stored` (see the header). Per provider (providers.ts):
 *   type     "api-key" (Anthropic API keys, sent as x-api-key) or "bearer"
 *   value    the key the data plane sends: an OAuth bundle's access token, else `stored`
 *   baseUrl  the only URL the data plane sends it to; sealed with it, so a run can't redirect it
 *   stored   claw-auth's own value, as given back by openProviderSecret (refresh needs the bundle)
 */
function sealedText(provider: string, stored: string, p: Presentation): string {
  const cfg = { baseUrl: p.baseUrl ?? undefined, authType: p.authType ?? undefined };
  return JSON.stringify({ type: presentsAs(provider, cfg.authType), value: bearerOf(provider, stored), baseUrl: providerBaseUrl(provider, cfg), stored });
}

const TIMEOUT_MS = 10_000;
/** The part of an opened credential claw-auth reads back: what it stored. */
const Sealed = z.object({ stored: z.string() });

/**
 * One vault call as claw-auth, with a short token for the credential's owner. The token is
 * minted per call: one op, 60 seconds, a throwaway session id (no run is involved), and the
 * owner's org, user and agent, so the vault seals or opens only under that owner's scope.
 */
async function vault(path: "/v1/encrypt" | "/v1/decrypt", scope: CredentialScope, item: Record<string, string>): Promise<Record<string, unknown>> {
  if (!CONFIG.clawEncryptionUrl) throw new Error("provider credentials need the vault (CLAW_ENCRYPTION_URL)");
  const token = mintEncryptionScopeToken({
    sessionId: `cred-${randomUUID()}`,
    orgId: scope.org,
    userId: scope.user,
    agentId: scope.agent,
    ops: [path === "/v1/encrypt" ? "encrypt" : "decrypt"],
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

/** Seal `text` under `scope` (any stored credential: provider keys, MCP connections). */
export async function sealCredentialText(scope: CredentialScope, text: string): Promise<string> {
  const out = await vault("/v1/encrypt", scope, { data: Buffer.from(text).toString("base64") });
  if (typeof out["ciphertext"] !== "string") throw new Error("vault /v1/encrypt: no ciphertext");
  return out["ciphertext"];
}

/** The text sealed under `scope` (claw-auth's own use: one audited vault call). */
export async function openCredentialText(scope: CredentialScope, ciphertext: string): Promise<string> {
  const out = await vault("/v1/decrypt", scope, { ciphertext });
  if (typeof out["data"] !== "string") throw new Error("vault /v1/decrypt: no data");
  return Buffer.from(out["data"], "base64").toString("utf8");
}

/**
 * Seal `stored` for its row: the columns to write. `iv` and `authTag` belonged to the old
 * ENCRYPTION_KEY scheme; the vault's ciphertext carries its own, so they are always null.
 */
export async function sealProviderSecret(
  scope: CredentialScope,
  provider: string,
  stored: string,
  p: Presentation,
): Promise<{ encryptedKey: string; iv: null; authTag: null }> {
  const data = Buffer.from(sealedText(provider, stored, p)).toString("base64");
  const out = await vault("/v1/encrypt", scope, { data });
  if (typeof out["ciphertext"] !== "string") throw new Error("vault /v1/encrypt: no ciphertext");
  return { encryptedKey: out["ciphertext"], iv: null, authTag: null };
}

/**
 * What claw-auth stored in the row sealed under `scope` (an API key or an OAuth bundle). Only
 * `stored` is returned; `value` and `baseUrl` are for the data plane and are rebuilt on reseal.
 */
export async function openProviderSecret(scope: CredentialScope, encryptedKey: string): Promise<string> {
  const out = await vault("/v1/decrypt", scope, { ciphertext: encryptedKey });
  if (typeof out["data"] !== "string") throw new Error("vault /v1/decrypt: no data");
  return Sealed.parse(JSON.parse(Buffer.from(out["data"], "base64").toString("utf8"))).stored;
}

/** A row's key, as a model call presents it (OAuth bundles give their access token): for building a run's provider configs. */
export async function openProviderKey(provider: string, row: { vaultScope: CredentialScope; encryptedKey: string }): Promise<string> {
  return bearerOf(provider, await openProviderSecret(row.vaultScope, row.encryptedKey));
}

/**
 * The key columns to write with `fields`: `secret` sealed for the row; or, when only how it is
 * presented changes (baseUrl, authType: both sealed with it), the row's stored key re-sealed;
 * otherwise none.
 */
export async function keyColumns(
  scope: CredentialScope,
  provider: string,
  fields: CredentialFields,
  secret: string | undefined,
  existing: { encryptedKey: string | null; baseUrl: string | null; authType: string | null; sharedCredentialId?: string | null } | null,
): Promise<{ encryptedKey: string; iv: null; authTag: null } | Record<string, never>> {
  // How the key will be presented after this write: the new value where given (null clears
  // it), else the row's current one.
  const p = {
    baseUrl: fields.baseUrl !== undefined ? fields.baseUrl : existing?.baseUrl,
    authType: fields.authType !== undefined ? fields.authType : existing?.authType,
  };
  // A new key: seal it with the presentation above.
  if (secret !== undefined) return sealProviderSecret(scope, provider, secret, p);
  // Same key, new URL or auth type: the sealed copy would still say the old one, and the data
  // plane only trusts what is sealed, so open the key and seal it again.
  const moved = (fields.baseUrl !== undefined && fields.baseUrl !== existing?.baseUrl) || (fields.authType !== undefined && fields.authType !== existing?.authType);
  // Nothing to reseal: no change, no key yet, or a binding row (its key is the shared row's).
  if (!moved || !existing?.encryptedKey || existing.sharedCredentialId) return {};
  return sealProviderSecret(scope, provider, await openProviderSecret(scope, existing.encryptedKey), p);
}
