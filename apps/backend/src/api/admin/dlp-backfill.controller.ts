import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { backfillStatus, DlpBackfillError, startBackfill, type DlpBackfillRun } from '@/services/dlp/backfill';
import { dlpConfigured } from '@/services/dlp/dlpConfig';
import type { AuthenticatedUser } from '@/types/express';

// ─── DLP backfill (/admin/dlp-backfill) ────────────────────────────────────────────────────
// Queues a PII scan for the caller's workspace's rows that were written before DLP was turned
// on, or scans them again after the detection rules changed (services/dlp/backfill.ts). Runs on
// the caller's workspace only. `run` starts a background run on the DLP worker and answers at
// once; `status` reports it. Counts and ids only: no content, no token.

/** DLP admins (the same permission as grants and the reveal log). Owners hold it by default. */
const dlpAdmin = { dlpAdmin: resourceAccess('DLP', AccessType.ADMIN) };

function caller(user: AuthenticatedUser | undefined): { id: string; workspaceId: string } {
  if (!user?.id || !user.workspaceId) {
    throw new ContractError(401, { success: false, error: 'Workspace not found for user' });
  }
  if (!dlpConfigured()) {
    throw new ContractError(503, { success: false, error: 'DLP is not available', code: 'DLP_UNAVAILABLE' });
  }
  return { id: user.id, workspaceId: user.workspaceId };
}

/** The run as the API shows it: without the position inside the table being walked. */
const shown = ({ after: _after, ...run }: DlpBackfillRun) => run;

/** GET /admin/dlp-backfill/status: the workspace's last run and the scan states of its rows. */
export const dlpBackfillStatus = controller(api.admin.dlpBackfill.status, { workspaceScoped: true, checks: dlpAdmin }, async ({ user }) => {
  const { workspaceId } = caller(user);
  const { mode, run, states, failed } = await backfillStatus(workspaceId);
  return { success: true as const, workspaceId, mode, run: run ? shown(run) : null, states, failed };
});

/** POST /admin/dlp-backfill/run: starts a run. `dryRun` defaults to true (count only). */
export const dlpBackfillRun = controller(api.admin.dlpBackfill.run, { workspaceScoped: true, checks: dlpAdmin }, async ({ body, user }) => {
  const { id, workspaceId } = caller(user);
  try {
    const { run } = await startBackfill(workspaceId, id, body);
    return { success: true as const, workspaceId, run: shown(run) };
  } catch (error) {
    if (error instanceof DlpBackfillError) {
      throw new ContractError(error.status, { success: false, error: error.message, code: error.code });
    }
    throw error;
  }
});
