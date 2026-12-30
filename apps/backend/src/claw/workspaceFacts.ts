/**
 * What Spaces tells claw-auth about a workspace on every call that names one: its Spaces org, the
 * org's name and the workspace's status, read from Spaces' own database (never from a browser).
 * claw-auth registers or confirms the workspace's Claw org from them, creating it for an org it
 * hasn't seen (xyne-claw-auth lib/spaces-mapping.ts). Sent in a query, they are signed with it
 * (auth/core/s2s/serviceAssertion.ts `qh`).
 */

import { db } from '@/database/client';

export interface WorkspaceFacts {
  spacesOrgId: string;
  status: string;
  spacesOrgName: string;
}

/** A workspace's org and status change rarely, and are read on every claw-auth call naming it. */
const FACTS_TTL_MS = 60_000;
const FACTS_MAX = 5_000;
const facts = new Map<string, { at: number; value: WorkspaceFacts | undefined }>();

/** The workspace's org and status, or undefined for a workspace Spaces doesn't have (cached a minute). */
export async function workspaceFacts(workspaceId: string): Promise<WorkspaceFacts | undefined> {
  if (!workspaceId) return undefined;
  const hit = facts.get(workspaceId);
  if (hit && Date.now() - hit.at < FACTS_TTL_MS) return hit.value;
  const ws = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: { orgId: true, status: true, organization: { select: { name: true } } },
  });
  const value = ws ? { spacesOrgId: ws.orgId, status: ws.status, spacesOrgName: ws.organization.name } : undefined;
  facts.delete(workspaceId);
  facts.set(workspaceId, { at: Date.now(), value });
  if (facts.size > FACTS_MAX) facts.delete(facts.keys().next().value!);
  return value;
}

/** `workspaceId=…&spacesOrgId=…&workspaceStatus=…&spacesOrgName=…` for a claw-auth call that names the workspace. */
export async function workspaceQuery(workspaceId: string): Promise<string> {
  const facts = await workspaceFacts(workspaceId);
  const qs = new URLSearchParams({ workspaceId });
  if (facts) {
    qs.set('spacesOrgId', facts.spacesOrgId);
    qs.set('workspaceStatus', facts.status);
    qs.set('spacesOrgName', facts.spacesOrgName);
  }
  return qs.toString();
}

/** claw-auth's 404 body for a workspace it has no Claw org for: "no agents". Any other 404 is an error. */
const WORKSPACE_UNMAPPED = 'workspace_unmapped';

/** Whether a 404 from /internal/agents/installed is claw-auth saying the workspace is unmapped. */
export async function isWorkspaceUnmapped(res: Response): Promise<boolean> {
  if (res.status !== 404) return false;
  const body = (await res.json().catch(() => undefined)) as { error?: unknown } | undefined;
  return body?.error === WORKSPACE_UNMAPPED;
}
