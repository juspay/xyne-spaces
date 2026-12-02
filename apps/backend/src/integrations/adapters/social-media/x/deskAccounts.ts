import { db } from '@/database/client';
import { ExternalSourcePlatform } from '@/integrations/core/types';

/** The X accounts connected to a desk (disconnected ones included). */
export async function xDeskAccounts(channelId: string | null) {
  if (!channelId) return [];
  return db.externalSource.findMany({
    where: { channelId, sourceType: ExternalSourcePlatform.X },
    select: { id: true, externalIdentifier: true, isActive: true, createdAt: true },
  });
}
export type XDeskAccount = Awaited<ReturnType<typeof xDeskAccounts>>[number];
