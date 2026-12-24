/**
 * The hosts a workflow credential's secret may be sent to (workflow_credentials.allowedHosts).
 *
 * The list is set by whoever can manage the credential (api/workflows-v2/sharing.controller.ts)
 * and sealed into the secret itself (encryption/sealedCredential.ts), which is what the encryption
 * service enforces: the column is the readable copy the UI shows. A change of hosts seals the
 * secret again; nothing here reads it.
 */
import {
  DEFAULT_CLASSIFIER_ENDPOINT,
  type AuthSpecificValues,
  type CredentialAuthType,
} from '@xyne/workflow-sdk';
import { db } from '@/database/client';
import {
  credentialDataToStore,
  credentialHosts,
  storedCredentialValues,
} from './encryption/sealedCredential';

export class CredentialChangedError extends Error {
  constructor() {
    super('The credential changed meanwhile; try again');
    this.name = 'CredentialChangedError';
  }
}

/** The credential's hosts, or null when there is no such credential in the workspace. */
export async function readCredentialHosts(
  workspaceId: string,
  name: string
): Promise<string[] | null> {
  const row = await db.workflowCredential.findUnique({
    where: { workspaceId_name: { workspaceId, name } },
    select: { allowedHosts: true },
  });
  return row ? row.allowedHosts : null;
}

/**
 * The credential's secret sealed with `hosts` (and the readable copy kept with it), as long as
 * nobody replaced its values meanwhile. `hosts` as stored; null when there is no such credential.
 */
export async function setCredentialHosts(
  workspaceId: string,
  name: string,
  raw: readonly string[],
  options: { keepUpdatedAt?: boolean } = {}
): Promise<string[] | null> {
  const hosts = credentialHosts(raw);
  const row = await db.workflowCredential.findUnique({
    where: { workspaceId_name: { workspaceId, name } },
    select: { id: true, authType: true, data: true, updatedAt: true },
  });
  if (!row) return null;
  const data = await credentialDataToStore(
    row.authType as CredentialAuthType,
    storedCredentialValues(row.data) as AuthSpecificValues,
    workspaceId,
    hosts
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

/** The host a step sends its credential to: an HTTP step's written-out `url`, a classifier's default service (an endpoint & key credential's own endpoint is added when it is sealed). */
function stepHost(type: unknown, config: Record<string, unknown>): string | null {
  if (type === 'HTTP_REQUEST' && typeof config['url'] === 'string')
    return literalHttpsHost(config['url']);
  if (type === 'CLASSIFIER_AGENT') return literalHttpsHost(DEFAULT_CLASSIFIER_ENDPOINT);
  return null;
}

/**
 * The hosts each credential of `workspaceId` is sent to today, by name: the address of every step
 * that sends it (an HTTP step's only when its URL's address is written out, not built from a
 * reference). A credential no step sends that way gets none.
 */
export async function hostsInUse(workspaceId: string): Promise<Map<string, Set<string>>> {
  const used = new Map<string, Set<string>>();
  const rows = await db.workflow.findMany({
    where: { workspaceId, workflowType: 'Workflow' },
    select: { context: true },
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
    if (!row.context) continue;
    try {
      walk(JSON.parse(row.context));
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
