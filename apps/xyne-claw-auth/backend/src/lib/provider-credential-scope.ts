/**
 * Which vault scope each stored provider credential row is sealed under, and what a run's
 * token and model calls name it by. No I/O: the vault calls are in provider-credential-vault.ts.
 */

import { createHash } from "node:crypto";

/** The vault scope a stored credential is sealed under. */
export interface CredentialScope {
  org: string;
  user: string;
  agent?: string | undefined;
  path: string;
}

/** Owner id of agent credentials (the agent itself, not a person). */
const AGENT_OWNER = "agent";

export const userCredentialScope = (orgId: string, userId: string, provider: string): CredentialScope => ({
  org: orgId,
  user: userId,
  path: `creds/user/${provider}`,
});

export const agentCredentialScope = (orgId: string, agentId: string, provider: string): CredentialScope => ({
  org: orgId,
  user: AGENT_OWNER,
  agent: agentId,
  path: `creds/agent/${provider}`,
});

export const sharedCredentialScope = (shared: { id: string; orgId: string; ownerUserId: string }): CredentialScope => ({
  org: shared.orgId,
  user: shared.ownerUserId,
  path: `creds/shared/${shared.id}`,
});

/**
 * What a model call names a listed credential by (the data plane's auth.rs credential_handle
 * computes the same): says nothing of the key.
 */
export function credentialHandle(s: CredentialScope): string {
  const id = [s.org, s.user, s.agent ?? "", s.path].join("\n");
  return `cred-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
}

/** The scope token's `creds` entry for a credential the run may use. */
export function credentialClaim(s: CredentialScope): Record<string, string> {
  return { org: s.org, sub: s.user, ...(s.agent ? { agt: s.agent } : {}), path: s.path };
}

/** A credential row's non-key columns a caller may write. */
export interface CredentialFields {
  model?: string | null;
  baseUrl?: string | null;
  authType?: string | null;
  reasoningEffort?: string | null;
}
