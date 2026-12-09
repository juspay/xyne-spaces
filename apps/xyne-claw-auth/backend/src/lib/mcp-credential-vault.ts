/**
 * MCP connector credentials (the four *_mcp_* connection tables) are sealed by the vault, like
 * provider keys (provider-credential-vault.ts): `encryptedCreds` holds the vault's ciphertext of
 * the credentials JSON, `iv` and `authTag` are null. Each row is sealed under its owner and a path
 * naming it by its natural key, so the vault can read it back from this database itself
 * (xyne-claw-encryption credentials.rs):
 *   user      { org: user's org, user,                          creds/mcp/user/<server> }
 *   agent     { org: agent's org, user "agent", agent,         creds/mcp/agent/<server>/<slug> }
 *   subagent  { org: definition's org, user "subagent", agent: definition, creds/mcp/subagent/<server>/<slug> }
 *   global    { org, user "org",                               creds/mcp/global/<server> }
 *
 * claw-auth never opens a row. It seals what a person typed or an OAuth callback returned, and
 * names a row by handle (credentialHandle) everywhere else: a run's tool call and tool listing,
 * an approved write, a health check, an app connector, the Gmail inbox worker. The data plane
 * opens it through the vault, only on a proof claw-auth can't forge (a device-signed run, the
 * person's device signature, or a delegation they signed), refreshes OAuth tokens itself and
 * hands the re-sealed row back (/internal/mcp-credentials/store). The vault refuses claw-auth's
 * own decrypt of `creds/mcp/…`, and eslint.config.mjs bans an opener here.
 *
 * Rows written before the vault (iv and authTag set) and global rows with no org resolve to no
 * credential: the person reconnects.
 */
import { prisma } from "../db.js";
import { credentialHandle, sealCredentialText, type CredentialScope } from "./provider-credential-vault.js";

export interface McpCredentialColumns {
  encryptedCreds: string;
  iv: string | null;
  authTag: string | null;
}

/** A row's sealed credentials, for a dispatched call: the scope and its handle. */
export interface SealedMcpCredential {
  scope: CredentialScope;
  handle: string;
  /** Changes whenever the row's credentials change (session fingerprint). */
  ciphertext: string;
}

export const AGENT_OWNER = "agent";
export const SUBAGENT_OWNER = "subagent";
export const ORG_OWNER = "org";

export const mcpUserScope = (orgId: string, userId: string, mcpServerId: string): CredentialScope => ({
  org: orgId,
  user: userId,
  path: `creds/mcp/user/${mcpServerId}`,
});

export const mcpAgentScope = (orgId: string, agentId: string, mcpServerId: string, slug: string): CredentialScope => ({
  org: orgId,
  user: AGENT_OWNER,
  agent: agentId,
  path: `creds/mcp/agent/${mcpServerId}/${slug}`,
});

export const mcpSubagentScope = (orgId: string, subagentDefinitionId: string, mcpServerId: string, slug: string): CredentialScope => ({
  org: orgId,
  user: SUBAGENT_OWNER,
  agent: subagentDefinitionId,
  path: `creds/mcp/subagent/${mcpServerId}/${slug}`,
});

export const mcpGlobalScope = (orgId: string, mcpServerId: string): CredentialScope => ({
  org: orgId,
  user: ORG_OWNER,
  path: `creds/mcp/global/${mcpServerId}`,
});

/** Where a row lives: the scope it is (or will be) sealed under, or null for a global row with no org. */
export type McpRowRef =
  | { kind: "user"; userId: string; mcpServerId: string }
  | { kind: "agent"; agentId: string; mcpServerId: string; slug: string }
  | { kind: "subagent"; subagentDefinitionId: string; mcpServerId: string; slug: string }
  | { kind: "global"; orgId: string | null; mcpServerId: string };

export async function mcpScopeOf(ref: McpRowRef): Promise<CredentialScope | null> {
  switch (ref.kind) {
    case "user": {
      const user = await prisma.user.findUnique({ where: { id: ref.userId }, select: { orgId: true } });
      if (!user) throw new Error(`MCP credentials: no user ${ref.userId}`);
      return mcpUserScope(user.orgId, ref.userId, ref.mcpServerId);
    }
    case "agent": {
      const agent = await prisma.agent.findUnique({ where: { id: ref.agentId }, select: { orgId: true } });
      if (!agent) throw new Error(`MCP credentials: no agent ${ref.agentId}`);
      return mcpAgentScope(agent.orgId, ref.agentId, ref.mcpServerId, ref.slug);
    }
    case "subagent": {
      const def = await prisma.subagentDefinition.findUnique({ where: { id: ref.subagentDefinitionId }, select: { orgId: true } });
      if (!def) throw new Error(`MCP credentials: no subagent definition ${ref.subagentDefinitionId}`);
      return mcpSubagentScope(def.orgId, ref.subagentDefinitionId, ref.mcpServerId, ref.slug);
    }
    case "global":
      return ref.orgId ? mcpGlobalScope(ref.orgId, ref.mcpServerId) : null;
  }
}

/** True when the row was sealed by the vault (no claw-auth iv/authTag). */
export function isVaultSealed(row: McpCredentialColumns): boolean {
  return !row.iv && !row.authTag;
}

/** The columns to write for `credentials` in the row `ref` names; every row is sealed under an org. */
export async function sealMcpCredentials(ref: McpRowRef, credentials: Record<string, unknown>): Promise<McpCredentialColumns> {
  const scope = await mcpScopeOf(ref);
  if (!scope) throw new Error("MCP credentials: a global row needs an org");
  return { encryptedCreds: await sealCredentialText(scope, JSON.stringify(credentials)), iv: null, authTag: null };
}

/** The handle a run's dispatched call names this row by; null when the row isn't vault-sealed. */
export async function sealedMcpCredential(ref: McpRowRef, row: McpCredentialColumns): Promise<SealedMcpCredential | null> {
  if (!isVaultSealed(row)) return null;
  const scope = await mcpScopeOf(ref);
  return scope ? { scope, handle: credentialHandle(scope), ciphertext: row.encryptedCreds } : null;
}
