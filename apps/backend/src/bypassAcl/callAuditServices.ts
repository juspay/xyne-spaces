import { db } from '@/database/client';
import { asService, asSystem } from './base';

/**
 * The call audit queue's work (queues/callAuditQueue.ts). A job carries only an audit id, so each
 * operation opens the audit's own workspace first. The services are loaded lazily: the workflow
 * runtime loads the step that adds jobs to the queue.
 */

/** Inert marker for the tenant context: only `workspaceId` is read by the stamper. */
const CALL_AUDIT_SERVICE_ACTOR = 'call-audit-worker';

/** False when there is no such audit. */
async function inAuditWorkspace(auditId: string, fn: () => Promise<void>): Promise<boolean> {
  const audit = await asSystem(
    ['CallAudit'],
    'call audit job carries only an audit id: its workspace must be resolved before any scope opens',
    async () => await db.callAudit.findUnique({ where: { id: auditId }, select: { workspaceId: true } }),
  );
  if (!audit) return false;
  await asService(
    ['CallAudit', 'CallAuditResult', 'CallAuditMoment', 'WorkflowExecution', 'Email'],
    'call audit job: no request context, scope opened from the audit\'s own workspace',
    CALL_AUDIT_SERVICE_ACTOR,
    audit.workspaceId,
    fn,
  );
  return true;
}

/** Checks the call. True when it is finished, so the run that waits for it can be told. */
export async function runCallAuditJob(auditId: string): Promise<boolean> {
  const { runCallAudit } = await import('@/services/callAudit/callAuditService');
  return inAuditWorkspace(auditId, () => runCallAudit(auditId));
}

/** Marks the audit failed after its last try. The error itself can name internal addresses: it stays in the log. */
export async function giveUpCallAuditJob(auditId: string): Promise<void> {
  const { failCallAudit } = await import('@/services/callAudit/callAuditService');
  await inAuditWorkspace(auditId, () => failCallAudit(auditId, 'The call could not be checked. Please try again.'));
}

/** Lets the run that waits for the audit go on, once its other audits are done too. */
export async function continueAfterCallAuditJob(auditId: string): Promise<void> {
  const { continueWorkflowAfterCallAudit } = await import('./workflowOperations');
  await inAuditWorkspace(auditId, () => continueWorkflowAfterCallAudit(auditId));
}

/** Audits that never finished, oldest first, whatever their workspace. */
export async function unfinishedCallAuditIds(): Promise<string[]> {
  const audits = await asSystem(
    ['CallAudit'],
    'call audit worker start: finds audits of every workspace whose job was lost',
    async () =>
      await db.callAudit.findMany({
        where: { status: { in: ['pending', 'running'] } },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: 1000,
      }),
  );
  return audits.map(({ id }) => id);
}
