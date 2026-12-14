/**
 * Writing a model credential row by its vault scope (provider-credential-scope.ts):
 * creds/user/<provider> (sub the user), creds/agent/<provider> (sub "agent", agt the agent),
 * creds/shared/<id> (sub its owner). Only a row that exists, holds its own key (not a binding)
 * and resolves to the very same scope: a write can't move a credential to another row. claw-auth
 * writes only what the data plane sealed (ciphertext) and the facts it read.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import type { CredentialFacts, SealedCredential } from "./data-plane.js";
import type { CredentialScope } from "./provider-credential-scope.js";

type Columns = { encryptedKey: string; iv: null; authTag: null; facts: CredentialFacts };
export interface ScopeClaim {
  org: string;
  sub: string;
  agt?: string | undefined;
  path: string;
}

export const claimOf = (s: CredentialScope): ScopeClaim => ({ org: s.org, sub: s.user, ...(s.agent ? { agt: s.agent } : {}), path: s.path });


/** How to write the row a scope names; null when there is no such row with its own key. */
export async function rowWriter(scope: ScopeClaim): Promise<((data: Columns) => Promise<unknown>) | null> {
  const [creds, kind, name, ...rest] = scope.path.split("/");
  if (creds !== "creds" || !name || rest.length) return null;
  switch (kind) {
    case "user": {
      if (scope.agt) return null;
      const row = await prisma.userProviderCredentials.findUnique({ where: { userId_provider: { userId: scope.sub, provider: name } }, include: { user: { select: { orgId: true } } } });
      if (!row || row.sharedCredentialId || row.user.orgId !== scope.org) return null;
      return (data) => prisma.userProviderCredentials.update({ where: { userId_provider: { userId: scope.sub, provider: name } }, data });
    }
    case "agent": {
      if (scope.sub !== "agent" || !scope.agt) return null;
      const row = await prisma.agentProviderCredentials.findUnique({ where: { agentId_provider: { agentId: scope.agt, provider: name } }, include: { agent: { select: { orgId: true } } } });
      if (!row || row.sharedCredentialId || row.agent.orgId !== scope.org) return null;
      return (data) => prisma.agentProviderCredentials.update({ where: { agentId_provider: { agentId: scope.agt!, provider: name } }, data });
    }
    case "shared": {
      if (scope.agt) return null;
      const row = await prisma.sharedProviderCredential.findUnique({ where: { id: name } });
      if (!row || row.orgId !== scope.org || row.ownerUserId !== scope.sub) return null;
      return (data) => prisma.sharedProviderCredential.update({ where: { id: name }, data });
    }
    default:
      return null;
  }
}

/** Keep what the data plane sealed for `scope`; false when there is no such row. */
export async function writeSealed(scope: CredentialScope, sealed: SealedCredential): Promise<boolean> {
  const write = await rowWriter(claimOf(scope));
  if (!write) return false;
  await write({ encryptedKey: sealed.ciphertext, iv: null, authTag: null, facts: sealed.facts });
  return true;
}

/** A row's key columns, to put back when a new key fails its check. */
export type KeySnapshot = { encryptedKey: string | null; iv: string | null; authTag: string | null; facts: unknown; sharedCredentialId?: string | null; baseUrl: string | null; authType: string | null } | null;

const KEY_COLUMNS = { encryptedKey: true, iv: true, authTag: true, facts: true, baseUrl: true, authType: true } as const;

/** The key columns of the row `scope` names (null when there is none yet). */
export async function snapshotKey(scope: CredentialScope): Promise<KeySnapshot> {
  const [, kind, name] = scope.path.split("/");
  if (!name) return null;
  if (kind === "user") return prisma.userProviderCredentials.findUnique({ where: { userId_provider: { userId: scope.user, provider: name } }, select: { ...KEY_COLUMNS, sharedCredentialId: true } });
  if (kind === "agent" && scope.agent) return prisma.agentProviderCredentials.findUnique({ where: { agentId_provider: { agentId: scope.agent, provider: name } }, select: { ...KEY_COLUMNS, sharedCredentialId: true } });
  if (kind === "shared") return prisma.sharedProviderCredential.findUnique({ where: { id: name }, select: KEY_COLUMNS });
  return null;
}

/** Put `snap` back on the row `scope` names; a row that didn't exist before is deleted. */
export async function restoreKey(scope: CredentialScope, snap: KeySnapshot): Promise<void> {
  const [, kind, name] = scope.path.split("/");
  if (!name) return;
  const data = snap ? { ...snap, facts: snap.facts ?? Prisma.DbNull } : null;
  if (kind === "user") {
    const where = { userId_provider: { userId: scope.user, provider: name } };
    await (data ? prisma.userProviderCredentials.update({ where, data }) : prisma.userProviderCredentials.delete({ where }));
  } else if (kind === "agent" && scope.agent) {
    const where = { agentId_provider: { agentId: scope.agent, provider: name } };
    await (data ? prisma.agentProviderCredentials.update({ where, data }) : prisma.agentProviderCredentials.delete({ where }));
  } else if (kind === "shared" && data) {
    const { sharedCredentialId: _s, ...shared } = data;
    await prisma.sharedProviderCredential.update({ where: { id: name }, data: shared });
  }
}
