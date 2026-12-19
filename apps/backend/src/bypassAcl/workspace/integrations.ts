import { inWorkspace } from '../base';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';

/**
 * Relocated from integrations/adapters/microsoft/refetch.ts. Finds messages already ingested into
 * the DL channel, matched by RFC Message-ID or external id.
 */
export function findIngestedEmailsInChannel(
  channelId: string,
  normalizedInternetMsgIds: string[],
  allInternetMsgIds: string[],
) {
  return inWorkspace(
    ['Email'],
    'refetch dedupe has to see every already-ingested message in the channel, not only those visible to the caller',
    currentWorkspaceScope(),
    async () =>
      await db.email.findMany({
        where: {
          channelId,
          OR: [
            ...(normalizedInternetMsgIds.length > 0 ? [{ rfcMessageId: { in: normalizedInternetMsgIds } }] : []),
            { externalMessageId: { in: allInternetMsgIds } },
          ],
        },
        select: { externalMessageId: true, rfcMessageId: true, externalThreadId: true },
      }),
  );
}

/**
 * Relocated from integrations/adapters/social-media/app-store/replySender.ts. Looks up a developer
 * response Xyne itself sent (sentByUserId set) for the review's external id.
 */
export function findXyneSentAppStoreResponse(externalId: string, workspaceId: string) {
  return inWorkspace(
    ['Email'],
    'keeps the lookup source-scoped; the Email ACL would narrow it to channels the caller can see',
    currentWorkspaceScope(),
    async () =>
      db.email.findFirst({
        where: {
          externalMessageId: externalId,
          workspaceId,
          sentByUserId: { not: null },
        },
        select: { id: true },
      }),
  );
}
