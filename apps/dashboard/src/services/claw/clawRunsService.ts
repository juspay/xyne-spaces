import {
  clawApiRequest,
  clawRequest,
  openClawRunText,
  openClawRuns,
  openClawTexts,
} from './clawRequest';
import type {
  AgentRun,
  AgentRunHealth,
  AgentRunMonitorDetail,
  AgentRunStatus,
} from './clawRunsTypes';

export interface ListAgentRunsOptions {
  status?: AgentRunStatus;
  allUsers?: boolean;
  userId?: string;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
}

export interface AgentRunUserFacet {
  userId: string;
  name: string | null;
  email: string | null;
  count: number;
}

export interface AgentRunPage {
  rows: AgentRun[];
  total: number;
  users: AgentRunUserFacet[];
}

// /runs/paged returns total as a sibling of data, which clawApiRequest would drop.
// Rows are the light list shape, so the detail dialog loads the full run itself.
export async function listAgentRuns(
  userId: string,
  agentSlug: string | undefined,
  options: ListAgentRunsOptions,
): Promise<AgentRunPage> {
  // No slug is the cross-agent listing: claw admins with scope=all, everyone else their own.
  const params = new URLSearchParams({
    limit: String(options.limit),
    offset: String(options.offset),
  });
  if (agentSlug) params.set('agentSlug', agentSlug);
  if (options.status) params.set('status', options.status);
  if (options.from) params.set('from', options.from);
  if (options.to) params.set('to', options.to);
  if (options.allUsers) {
    params.set('scope', 'all');
    params.set('facets', '1');
    if (options.userId) params.set('userId', options.userId);
  }

  const body = await clawRequest<{
    data: AgentRun[];
    total: number;
    facets?: { users: AgentRunUserFacet[] };
  }>(`/api/v1/runs/paged?${params.toString()}`, {
    headers: { ...(userId ? { 'x-user-id': userId } : {}) },
  });
  return {
    rows: await openClawRuns(await openClawTexts(body.data, 'run')),
    total: body.total,
    users: body.facets?.users ?? [],
  };
}

const agentMonitorPath = (agentSlug: string): string =>
  `/agents/${encodeURIComponent(agentSlug)}/monitor`;

export function getAgentRunHealth(
  userId: string,
  agentSlug: string,
  days = 7,
): Promise<AgentRunHealth> {
  return clawApiRequest<AgentRunHealth>(`${agentMonitorPath(agentSlug)}?days=${days}`, { userId });
}

export async function getAgentRunMonitorDetail(
  userId: string,
  agentSlug: string,
  sessionId: string,
): Promise<AgentRunMonitorDetail> {
  const detail = await clawApiRequest<AgentRunMonitorDetail>(
    `${agentMonitorPath(agentSlug)}/runs/${encodeURIComponent(sessionId)}`,
    { userId, texts: 'runDetail' },
  );
  // A delegated child's text lives in its parent's run: the detail opens in the run's conversation.
  return openClawRunText(detail.run.agentSlug, detail.run.conversationId, detail);
}

export function closeLostAgentRuns(
  userId: string,
  agentSlug: string,
  sessionIds: string[],
): Promise<{ closed: string[]; skipped: string[] }> {
  return clawApiRequest<{ closed: string[]; skipped: string[] }>(
    `${agentMonitorPath(agentSlug)}/close-lost`,
    { userId, method: 'POST', body: JSON.stringify({ sessionIds }) },
  );
}

/** The user's own recent failed runs, across agents. */
export async function listOwnFailedRuns(
  userId: string,
  since: string,
  limit = 50,
): Promise<AgentRun[]> {
  const params = new URLSearchParams({
    status: 'failed',
    from: since,
    limit: String(limit),
    offset: '0',
  });
  const body = await clawRequest<{ data: AgentRun[] }>(`/api/v1/runs/paged?${params.toString()}`, {
    headers: { 'x-user-id': userId },
  });
  return openClawRuns(await openClawTexts(body.data, 'run'));
}

export async function getAgentRun(userId: string, sessionId: string): Promise<AgentRun> {
  const run = await clawApiRequest<AgentRun>(`/runs/${encodeURIComponent(sessionId)}`, {
    userId,
    texts: 'run',
  });
  return openClawRunText(run.agentSlug, run.conversationId, run);
}

export async function listConversationRuns(
  userId: string,
  conversationId: string,
  agentSlug: string,
): Promise<AgentRun[]> {
  const params = new URLSearchParams({ conversationId, agentSlug, limit: '200' });
  return openClawRuns(
    await clawApiRequest<AgentRun[]>(`/runs?${params.toString()}`, { userId, texts: 'run' }),
  );
}
