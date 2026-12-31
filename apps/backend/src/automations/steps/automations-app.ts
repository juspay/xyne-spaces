import { runAsApp } from '@/apps/system/runAsApp';
import { getUserIdentityData } from '@/bypassAcl/userServices';
import type { AutomationContext } from '../types/context';

/** The automation's author can no longer act in its workspace (inactive, left), so neither can it. */
export class AutomationAuthorUnavailableError extends Error {
  constructor(authorId: string, workspaceId: string) {
    super(`Automation author ${authorId} can no longer act in workspace ${workspaceId}`);
    this.name = 'AutomationAuthorUnavailableError';
  }
}

/**
 * Runs an automation step's work as the automations system app, under the ACLs.
 *
 * With system.automation_run:write, every table allows the run what the app's own rule allows
 * (its own DMs, its own messages) or what the automation's author could do (acl/either-acl.ts):
 * the run never reaches past its author. The author comes from the run's stored context, never
 * from the step's rendered input, and is resolved with their current role, so a demoted or
 * removed author takes the automation's reach down with them.
 *
 * Rows the step writes for itself should name the app's user (`appUserId`). Writes that belong to
 * other people (their notifications, mention activities) run after this, outside the run.
 */
export async function runAsAutomationsApp<T>(
  context: AutomationContext,
  fn: (appUserId: string) => Promise<T>,
): Promise<T> {
  const { id: automationId, workspaceId, createdById } = context.automation;
  const author = await getUserIdentityData(createdById, workspaceId);
  if (!author) throw new AutomationAuthorUnavailableError(createdById, workspaceId);
  return runAsApp(
    {
      app: 'automations',
      workspaceId,
      subject: {
        automationRun: {
          automationId,
          author: {
            userId: author.id,
            role: author.role,
            ...(author.orgRole ? { orgRole: author.orgRole } : {}),
            ...(author.memberId ? { memberId: author.memberId } : {}),
          },
        },
      },
    },
    ({ appUserId }) => fn(appUserId),
  );
}
