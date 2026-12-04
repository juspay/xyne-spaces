import '@/integrations/adapters/social-media';
import { db } from '@/database/client';
import { pollZernioSource } from '@/bypassAcl/emailFetchServices';
import { logger } from '@/utils/logger';

const TAG = '[ZernioPollWorker]';

/**
 * Pulls every Facebook/Instagram account connected through Zernio from Zernio's API. This is
 * the delivery path that needs nothing inbound: no public webhook URL, relay or VPN rule. When
 * the webhook also reaches us, the poll only fills gaps (both carry the same Meta ids).
 */
class ZernioPollWorker {
  async run(): Promise<void> {
    const sources = await db.externalSource.findMany({
      where: { name: { startsWith: 'zernio-' }, isActive: true },
      select: { id: true, workspaceId: true },
    });
    if (sources.length === 0) return;

    let added = 0;
    let failed = 0;
    // One at a time: every account shares the workspace's Zernio rate limit.
    for (const source of sources) {
      try {
        added += await pollZernioSource(source.workspaceId, source.id);
      } catch (error) {
        failed++;
        logger.error(`${TAG} Poll failed for source ${source.id}`, { error });
      }
    }
    logger.info(`${TAG} Poll complete`, { accounts: sources.length, added, failed });
  }
}

export const zernioPollWorker = new ZernioPollWorker();
