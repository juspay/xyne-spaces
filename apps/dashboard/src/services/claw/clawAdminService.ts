import { connectorCredentialsBody } from './clawMcpService';
import {
  parseTextMarker,
  textMarker,
} from '../../../../../packages/xyne-claw-shared/src/text-refs';
import {
  CLAW_API_BASE,
  ClawApiError,
  clawApiRequest,
  clawRequest,
  openClawTexts,
} from './clawRequest';
import {
  clawAdminPasskeyHeaders,
  clawAdminRequest,
  clawConnectorAddressPasskeyHeaders,
  clawTextActivateSignature,
  credentialPlace,
  withSealedClawTexts,
  type ClawHandle,
  type ConnectorRef,
} from './clawDevice';
import { handleTarget } from '../../../../../packages/xyne-claw-shared/browser/device';
import { connectorApprovalTarget } from '../../../../../packages/xyne-claw-shared/src/mcp/connector-address';
import type {
  AdminAccessFlags,
  AdminDateRange,
  AdminOrgScope,
  AdminScheduledJob,
  AgentRequestItem,
  AdminMcpServerSummary,
  AgentUsageStat,
  AuditLogEntry,
  CredentialField,
  McpGlobalCredsDetail,
  McpPublishRequest,
  PlatformAdmin,
} from './clawAdminTypes';

const scopeQuery = (scope: AdminOrgScope): string => (scope === 'all' ? '?orgScope=all' : '');

export async function checkAdminAccess(userId: string): Promise<AdminAccessFlags> {
  try {
    return await clawApiRequest<AdminAccessFlags>(
      `/admin/roles/check/${encodeURIComponent(userId)}`,
      { userId },
    );
  } catch {
    return { isAgentAdmin: false, isOrgAdmin: false, hasSearchEvalAccess: false };
  }
}

export async function listPendingRequests(
  userId: string,
  scope: AdminOrgScope,
): Promise<AgentRequestItem[]> {
  const requests = await clawApiRequest<AgentRequestItem[]>(
    `/agents/requests/pending${scopeQuery(scope)}`,
    { userId, openTexts: false },
  );
  return openClawTexts(requests.map(withSkillBase));
}

/** A sealed skill proposal (`⟦text:t@n⟧`, base `v:<m>`) gets its base version's marker, opened with it for the diff. */
function withSkillBase(request: AgentRequestItem): AgentRequestItem {
  const proposed = parseTextMarker(request.proposedContent);
  const base = /^v:(\d+)$/.exec(request.baseContentHash ?? '')?.[1];
  return request.requestType === 'skill_update' && proposed?.version && base
    ? {
        ...request,
        baseContent: textMarker(proposed.id, Number(base)),
        proposedTextKey: `${proposed.id}@${proposed.version}`,
      }
    : request;
}

export async function getClawAgentBySlug(
  userId: string,
  slug: string,
): Promise<{
  id: string;
  name?: string;
  spacesAppId: string | null;
  spacesAppTokenConfigured?: boolean;
}> {
  return clawApiRequest(`/agents/${encodeURIComponent(slug)}`, { userId });
}

export async function approveAgentRequest(userId: string, asked: AgentRequestItem): Promise<void> {
  const what =
    asked.targetType === 'skill' ? `skill ${asked.skillSlug}` : `agent ${asked.agentSlug}`;
  const target =
    asked.targetType === 'skill'
      ? `skill ${asked.skillId} ${asked.skillSlug}`
      : `agent ${asked.agentId} ${asked.agentSlug}`;
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'request-approve',
      target: `${asked.requestType} ${target}`,
      words:
        asked.requestType === 'push_to_global'
          ? `make the ${what} available to everyone`
          : `approve the request for the ${what}`,
    },
    `/agents/requests/${encodeURIComponent(asked.id)}/approve`,
    { method: 'POST' },
  );
}

/**
 * Approve or reject a skill_update proposal (applied by claw-auth, not just marked). A sealed one
 * (`proposedTextKey`, `t_…@n`) is signed by this device: the data plane activates or rejects that version.
 * Approving one for a skill everyone uses also asks for the admin's passkey.
 */
export async function resolveSkillUpdateRequest(
  userId: string,
  asked: AgentRequestItem,
  decision: 'approve' | 'reject',
): Promise<void> {
  const { proposedTextKey, skillId, skillSlug } = asked;
  const init = async (): Promise<RequestInit> => {
    const deviceSignature = proposedTextKey
      ? await clawTextActivateSignature(
          proposedTextKey,
          decision === 'approve' ? 'activate' : 'reject',
        )
      : undefined;
    return { method: 'POST', body: JSON.stringify(deviceSignature ? { deviceSignature } : {}) };
  };
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'skill-update-approve',
      target: `${skillId} ${skillSlug} ${proposedTextKey}`,
      words: `update the skill ${skillSlug} for everyone`,
    },
    `/skills/skill-update-requests/${encodeURIComponent(asked.id)}/${decision}`,
    init,
  );
}

/** The reject body: the reviewer's note sealed here for the request, so claw-auth stores only its marker. */
export const sealedNote = (
  requestId: string,
  note: string | undefined,
): Promise<{ note?: string }> =>
  withSealedClawTexts<{ note?: string }>(note ? { note } : {}, {
    note: ['request-note', { requestId }],
  });

export async function rejectAgentRequest(
  userId: string,
  requestId: string,
  note?: string,
): Promise<void> {
  await clawApiRequest<unknown>(`/agents/requests/${encodeURIComponent(requestId)}/reject`, {
    userId,
    method: 'POST',
    body: JSON.stringify(await sealedNote(requestId, note)),
  });
}

export function listPlatformAdmins(userId: string): Promise<PlatformAdmin[]> {
  return clawApiRequest<PlatformAdmin[]>('/admin/roles?role=CLAW_ADMIN', { userId });
}

export async function listAuditLogs(
  userId: string,
  opts: {
    scope: AdminOrgScope;
    limit?: number;
    offset?: number;
    eventType?: string;
    targetId?: string;
    startDate?: string;
  },
): Promise<{ rows: AuditLogEntry[]; total: number }> {
  const params = new URLSearchParams({
    limit: String(opts.limit ?? 50),
    offset: String(opts.offset ?? 0),
  });
  if (opts.eventType) params.set('eventType', opts.eventType);
  if (opts.targetId) params.set('targetId', opts.targetId);
  if (opts.startDate) params.set('startDate', opts.startDate);
  if (opts.scope === 'all') params.set('orgScope', 'all');

  const body = await clawRequest<{ data: AuditLogEntry[]; total: number }>(
    `/api/v1/admin/audit-logs?${params.toString()}`,
    { headers: { 'x-user-id': userId } },
  );
  return { rows: body.data, total: body.total };
}

export async function listAgentUsageStats(
  userId: string,
  days: AdminDateRange,
  scope: AdminOrgScope,
): Promise<AgentUsageStat[]> {
  const params = new URLSearchParams({ days: String(days) });
  if (scope === 'all') params.set('orgScope', 'all');
  return clawApiRequest<AgentUsageStat[]>(`/admin/usage/stats?${params.toString()}`, { userId });
}

export async function listAdminScheduledJobs(
  userId: string,
  opts: {
    scope: AdminOrgScope;
    status?: string;
    agentSlug?: string;
    jobUserId?: string;
    limit?: number;
    offset?: number;
  },
): Promise<{ rows: AdminScheduledJob[]; total: number }> {
  const params = new URLSearchParams({
    limit: String(opts.limit ?? 50),
    offset: String(opts.offset ?? 0),
  });
  if (opts.status) params.set('status', opts.status);
  if (opts.agentSlug) params.set('agentSlug', opts.agentSlug);
  if (opts.jobUserId) params.set('userId', opts.jobUserId);
  if (opts.scope === 'all') params.set('orgScope', 'all');
  return clawApiRequest<{ rows: AdminScheduledJob[]; total: number }>(
    `/admin/scheduled-jobs?${params.toString()}`,
    { userId },
  );
}

export async function cancelScheduledJob(userId: string, jobId: string): Promise<void> {
  await clawApiRequest<unknown>(`/scheduled-jobs/${encodeURIComponent(jobId)}`, {
    userId,
    method: 'DELETE',
  });
}

export async function listMcpPublishRequests(userId: string): Promise<McpPublishRequest[]> {
  return clawApiRequest<McpPublishRequest[]>('/servers/publish-requests', { userId });
}

/**
 * Approves the version reviewed (a later edit is a conflict) and its URL and headers as shown, for
 * the connector's org, with the admin's passkey (from the click).
 */
export async function approveServerPublish(
  userId: string,
  server: McpPublishRequest,
): Promise<void> {
  const target = await connectorApprovalTarget(server.type, server.httpConfigTemplate);
  if (!target) {
    throw new Error(
      "The connector's URL must start with a fixed https host, and its URL and headers must be plain ASCII text",
    );
  }
  const headers = await clawConnectorAddressPasskeyHeaders(server.orgId, target);
  await clawApiRequest<unknown>(
    `/servers/publish-requests/${encodeURIComponent(server.id)}/approve`,
    {
      userId,
      method: 'POST',
      headers,
      body: JSON.stringify({ definitionUpdatedAt: server.definitionUpdatedAt }),
    },
  );
}

export async function rejectServerPublish(
  userId: string,
  serverId: string,
  note?: string,
): Promise<void> {
  await clawApiRequest<unknown>(
    `/servers/publish-requests/${encodeURIComponent(serverId)}/reject`,
    { userId, method: 'POST', body: JSON.stringify(note ? { note } : {}) },
  );
}

export async function listAdminMcpServers(userId: string): Promise<AdminMcpServerSummary[]> {
  return clawApiRequest<AdminMcpServerSummary[]>('/admin/mcp-servers', { userId });
}

/**
 * Deletes every stored credential for a switched-off connector; everyone reconnects after.
 * Asks for the admin's passkey (from the click).
 */
export async function revokeMcpServerCredentials(userId: string, type: string): Promise<void> {
  const headers = await clawAdminPasskeyHeaders('mcp-connector-revoke', type);
  await clawApiRequest<unknown>(
    `/admin/mcp-servers/${encodeURIComponent(type)}/revoke-credentials`,
    { userId, method: 'POST', headers },
  );
}

export async function listCredentialFields(): Promise<Record<string, CredentialField[]>> {
  return clawApiRequest<Record<string, CredentialField[]>>('/servers/credential-fields');
}

export async function getMcpGlobalCredentials(
  userId: string,
  type: string,
): Promise<McpGlobalCredsDetail> {
  return clawApiRequest<McpGlobalCredsDetail>(
    `/admin/mcp-servers/${encodeURIComponent(type)}/global-credentials`,
    { userId },
  );
}

export async function setMcpGlobalCredentials(
  userId: string,
  server: ConnectorRef,
  credentials: Record<string, string>,
): Promise<void> {
  const path = `/admin/mcp-servers/${encodeURIComponent(server.type)}/global-credentials`;
  const place = credentialPlace.orgConnector(server);
  const box = await connectorCredentialsBody(`${path}/intake`, userId, place, credentials);
  await clawAdminRequest(
    userId,
    {
      role: 'org-admin',
      action: 'org-connection-save',
      target: server.type,
      words: `save the organization’s shared ${server.type} connection`,
    },
    path,
    { method: 'PUT', body: JSON.stringify(box) },
  );
}

export async function deleteMcpGlobalCredentials(userId: string, type: string): Promise<void> {
  await clawAdminRequest(
    userId,
    {
      role: 'org-admin',
      action: 'org-connection-remove',
      target: type,
      words: `delete the organization’s shared ${type} connection`,
    },
    `/admin/mcp-servers/${encodeURIComponent(type)}/global-credentials`,
    { method: 'DELETE' },
  );
}

export async function promoteAgent(userId: string, agent: ClawHandle): Promise<void> {
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'agent-promote',
      target: handleTarget(agent),
      words: `make the agent ${agent.slug} available to everyone`,
    },
    `/agents/${encodeURIComponent(agent.slug)}/promote`,
    { method: 'POST' },
  );
}

export async function demoteAgent(userId: string, agent: ClawHandle): Promise<void> {
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'agent-demote',
      target: handleTarget(agent),
      words: `make the agent ${agent.slug} personal again`,
    },
    `/agents/${encodeURIComponent(agent.slug)}/demote`,
    { method: 'POST' },
  );
}

/**
 * Add the agent to the current Spaces workspace and approve its permissions.
 * The caller must be a Spaces workspace admin and own or administer the agent.
 */
/** Ids of the Claw agents added to the current Spaces workspace (claw-auth maps Spaces' agent apps back to agents). */
export async function listWorkspaceClawAgentIds(): Promise<string[]> {
  const data = await clawApiRequest<{ agentIds?: string[] }>('/agents/spaces-registrations');
  return data.agentIds ?? [];
}

export async function registerAgentInSpaces(slug: string): Promise<void> {
  await clawApiRequest<unknown>(`/agents/${encodeURIComponent(slug)}/register-in-spaces`, {
    method: 'POST',
  });
}

export async function uploadAgentPicture(slug: string, file: File): Promise<void> {
  const form = new FormData();
  form.append('picture', file, file.name);
  // eslint-disable-next-line local-rules/no-fetch-use-axios
  const res = await fetch(
    `${CLAW_API_BASE}/api/v1/agents/${encodeURIComponent(slug)}/upload-picture`,
    { method: 'POST', credentials: 'include', body: form },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ClawApiError(res.status, body.error ?? `Upload failed: ${res.status}`);
  }
}
