import { asService, asSystem } from './base';
import { db } from '@/database/client';
import { externalSourceCore } from '@/integrations/core/core';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import type { BitbucketWebhookService } from '@/services/bitbucketWebhookService';
import type { BitbucketWebhookEnvelope } from '@/types/bitbucketWebhook';
import type { GitHubWebhookService } from '@/services/githubWebhookService';
import { runWithScopeParent } from '@/services/scopeContext';

/**
 * Relocated from integrations/routes/external-source-sync.ts's sync route. Unauthenticated
 * external-source webhook → workspace resolved from the source row itself, not a request
 * session, so scope is opened explicitly before the ingest writes (tickets, conversations,
 * messages) run.
 */
export async function ingestExternalSource(
  workspaceId: string,
  ...args: Parameters<typeof externalSourceCore.ingest>
): ReturnType<typeof externalSourceCore.ingest> {
  const source = args[3];
  // What is ingested is for the source it came in on: with no source there is no record to run it for, so it is
  // refused (callers answer an unknown source before getting here).
  if (!source) {
    throw new Error('External source ingest: no source to ingest for');
  }
  return asService(
    ['EmailChannelPreference', 'User', 'Ticket', 'Conversation', 'Message', 'Channel'],
    'external source ingest: unauthenticated webhook, workspace resolved from the source row itself',
    'external-source-ingest',
    workspaceId,
    // No user token: everything it writes is for the source.
    () => runWithScopeParent({ kind: 'source', id: source.id }, () => externalSourceCore.ingest(...args)),
  );
}

/**
 * Relocated from services/bitbucketWebhookService.ts's handleWebhookEvent. Unauthenticated
 * webhook (no req.user): the internal workspaceId in the request URL is the only tenant signal,
 * so scope is opened explicitly before the ticket_assignments / user_workload_mappings writes
 * this event triggers downstream.
 */
export function runBitbucketWebhook(
  service: BitbucketWebhookService,
  workspaceId: string,
  eventKey: string,
  payload: BitbucketWebhookEnvelope,
): ReturnType<BitbucketWebhookService['processWebhookEvent']> {
  return asService(
    ['TicketAssignment', 'UserWorkloadMapping'],
    'bitbucket webhook: unauthenticated, workspaceId comes only from the internal request URL',
    'bitbucket-webhook',
    workspaceId,
    () => service.processWebhookEvent(eventKey, payload, workspaceId),
  );
}

/**
 * Relocated from services/githubWebhookService.ts's handleWebhookEvent. Unauthenticated webhook
 * (no req.user). The /webhooks/github/:workspaceId route carries a workspaceId — used to
 * open scope before the PR-metrics/ticket-sync writes pull_request events trigger.
 */
export function runGitHubWebhook(
  service: GitHubWebhookService,
  eventType: string,
  payload: unknown,
  workspaceId: string,
): ReturnType<GitHubWebhookService['processWebhookEvent']> {
  return asService(
    ['PullRequests', 'Ticket', 'TicketActivity', 'WorkflowExecution', 'Workflow'],
    'github webhook: unauthenticated, workspaceId comes only from the internal request URL',
    'github-webhook',
    workspaceId,
    () => service.processWebhookEvent(eventType, payload, workspaceId),
  );
}

/**
 * Relocated from integrations/adapters/social-media/x/streamWorker.ts's loadXAppGroups. The X stream supervisor
 * runs one stream per tenant X app, and an app's accounts can sit in any workspace, so it lists every workspace's
 * active X sources (ids, credentials and desk channel only). Each event it reads is then ingested in its source's
 * own workspace (ingestExternalSource).
 */
export function listActiveXSourcesInEveryWorkspace() {
  return asSystem(
    ['ExternalSource'],
    'X activity streams: active X sources of every workspace, grouped by tenant X app (one stream per app)',
    async () =>
      await db.externalSource.findMany({
        where: { sourceType: ExternalSourcePlatform.X, isActive: true },
        select: { id: true, credentials: true, channelId: true },
        orderBy: { createdAt: 'asc' },
      }),
  );
}
