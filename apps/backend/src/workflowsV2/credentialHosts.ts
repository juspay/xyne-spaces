/**
 * The hosts a workflow credential's secret may be sent to (workflow_credentials.allowedHosts).
 *
 * The list is set by whoever can manage the credential (api/workflows-v2/sharing.controller.ts)
 * and sealed into the secret itself (encryption/sealedCredential.ts), which is what the encryption
 * service enforces: the column is the readable copy the UI shows. A change of hosts seals the
 * secret again; nothing here reads it. Fewer hosts reseal the stored secret; a host it does not
 * have takes the secret again, as the user types it (`secrets`), never the stored one.
 */
import {
  type AuthSpecificValues,
  type CredentialAuthType,
  validateCredentialValues,
  VersionStatus,
} from '@xyne/workflow-sdk';
import { db } from '@/database/client';
import {
  CredentialHostsError,
  credentialDataToStore,
  credentialHosts,
  resealedSecretFields,
  storedCredentialValues,
} from './encryption/sealedCredential';

export class CredentialChangedError extends Error {
  constructor() {
    super('The credential changed meanwhile; try again');
    this.name = 'CredentialChangedError';
  }
}

/**
 * The credential's hosts, and the secret fields to enter again to add one (none when its hosts are
 * not sealed); null when there is no such credential in the workspace.
 */
export async function readCredentialHosts(
  workspaceId: string,
  name: string
): Promise<{ hosts: string[]; secretFields: { key: string; label: string }[] } | null> {
  const row = await db.workflowCredential.findUnique({
    where: { workspaceId_name: { workspaceId, name } },
    select: { allowedHosts: true, authType: true },
  });
  return row ? { hosts: row.allowedHosts, secretFields: resealedSecretFields(row.authType) } : null;
}

/**
 * The credential's secret sealed with `hosts` (and the readable copy kept with it), as long as
 * nobody replaced its values meanwhile. `secrets`: its secret fields as the user typed them again,
 * which adding a host needs (else `CredentialSecretNeededError`). `hosts` as stored; null when
 * there is no such credential.
 */
export async function setCredentialHosts(
  workspaceId: string,
  name: string,
  raw: readonly string[],
  options: { keepUpdatedAt?: boolean; secrets?: Readonly<Record<string, string>> } = {}
): Promise<string[] | null> {
  const hosts = credentialHosts(raw);
  const row = await db.workflowCredential.findUnique({
    where: { workspaceId_name: { workspaceId, name } },
    select: { id: true, authType: true, data: true, updatedAt: true },
  });
  if (!row) return null;
  const values = storedCredentialValues(row.data) as Record<string, unknown>;
  const labels = new Map(resealedSecretFields(row.authType).map(({ key, label }) => [key, label]));
  const typed = Object.entries(options.secrets ?? {});
  for (const [key, secret] of typed) {
    const label = labels.get(key);
    if (!label) throw new CredentialHostsError(`"${key}" is not a secret of this credential`);
    if (!secret.trim())
      throw new CredentialHostsError(`Enter the credential's ${label} to add a host`);
    values[key] = secret;
  }
  // A secret typed here meets the same rules as one saved with the credential (no line break in a
  // header value, …). The error names no value.
  if (typed.length > 0) {
    try {
      validateCredentialValues(row.authType as CredentialAuthType, values);
    } catch {
      throw new CredentialHostsError('The secret entered is not a valid value for this credential');
    }
  }
  const data = await credentialDataToStore(
    row.authType as CredentialAuthType,
    values as AuthSpecificValues,
    workspaceId,
    hosts,
    // What was typed here is sealed as typed, whatever it looks like; the rest is the row's own.
    typed.map(([key]) => key)
  );
  const { count } = await db.workflowCredential.updateMany({
    where: { id: row.id, workspaceId, data: row.data },
    data: {
      data,
      allowedHosts: hosts,
      updatedAt: options.keepUpdatedAt ? row.updatedAt : new Date(),
    },
  });
  if (count !== 1) throw new CredentialChangedError();
  return hosts;
}

/** The host a step sends its credential to: an HTTP step's written-out `url`. A classifier has no default service any more; its endpoint & key credential's own endpoint is added when it is sealed. */
function stepHost(type: unknown, config: Record<string, unknown>): string | null {
  if (type === 'HTTP_REQUEST' && typeof config['url'] === 'string')
    return literalHttpsHost(config['url']);
  return null;
}

/**
 * The hosts each credential of `workspaceId` is sent to today, by name: the address of every step
 * that sends it (an HTTP step's only when its URL's address is written out, not built from a
 * reference). A credential no step sends that way gets none.
 */
export async function hostsInUse(workspaceId: string): Promise<Map<string, Set<string>>> {
  const used = new Map<string, Set<string>>();
  // Of what runs or may next: a replaced version sends nothing new.
  const rows = await db.workflowVersion.findMany({
    where: { workspaceId, status: { not: VersionStatus.ARCHIVED } },
    select: { config: true },
  });
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = node as Record<string, unknown>;
    const config = record['config'] as Record<string, unknown> | undefined;
    if (config && typeof config === 'object' && typeof config['credentialName'] === 'string') {
      const host = stepHost(record['type'], config);
      if (host) {
        const hosts = used.get(config['credentialName']) ?? new Set<string>();
        hosts.add(host);
        used.set(config['credentialName'], hosts);
      }
    }
    Object.values(record).forEach(walk);
  };
  for (const row of rows) {
    try {
      walk(JSON.parse(row.config));
    } catch {
      // Not JSON: it names no step.
    }
  }
  return used;
}

/** The host of `url` when its address is written out (no `{{reference}}` before the path) and it is https; else null. */
function literalHttpsHost(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed.toLowerCase().startsWith('https://')) return null;
  const addressEnd = trimmed.slice('https://'.length).search(/[/?#]/);
  const address = addressEnd === -1 ? trimmed : trimmed.slice(0, 'https://'.length + addressEnd);
  if (address.includes('{{') || address.includes('{%')) return null;
  try {
    const host = new URL(address).hostname;
    return credentialHosts([host])[0] ?? null;
  } catch {
    return null;
  }
}
