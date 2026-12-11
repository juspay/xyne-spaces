import { transaction, inWorkspace } from '../base';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { ReleaseReportService } from '@/services/releaseReports/releaseReportService';
import type { ReleaseReport } from '@xyne/shared';
import { advisoryXactLock } from '@/bypassAcl/lockServices';
import type { DbUser } from '@/database/db';

export function publishTx(ticketId: string, self: ReleaseReportService, publisher: DbUser, report: ReleaseReport) {
  // The backend publishes the report as the release bot: the publisher may not be in a public
  // release channel and does not own the bot's canvas. The controller has checked their access.
  return inWorkspace(['Ticket', 'Canvas', 'Message'], 'publish a release report as the release bot, after the controller checked the publisher', currentWorkspaceScope(), () => transaction([], 'publish: advisory lock guarding concurrent report publish must commit atomically', db,
    async (tx) => {
      await advisoryXactLock(tx, ['Ticket'],
        'release report: serialize publishing of one ticket\'s release report',
        'release-report:' + ticketId);
      return self.publishLocked(ticketId, publisher, report);
    },
    { maxWait: 10_000, timeout: 60_000 }
  ));
}
