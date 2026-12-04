import type { ExternalSource } from '@prisma/client';
import { BaseTransformer } from '@/integrations/core/baseTransformer';
import { ExternalSourcePlatform, type NormalizedData, type ParseResult } from '@/integrations/core/types';
import { db } from '@/database/client';
import { FacebookTransformer } from '../facebook/transformer';
import { InstagramTransformer } from '../instagram/transformer';
import { encodeZernioThread } from './threadIds';
import type { ZernioItem } from './types';

/**
 * Runs the Facebook or Instagram transformer on an item ZernioFlow mapped, then:
 * - gives comment/mention tickets a thread id that carries what a Zernio reply needs;
 * - drops items already stored. Zernio delivers at least once and was seen sending the same
 *   event two or three times; core would catch the duplicate too, but only after downloading
 *   attachments again and re-running postprocess, which re-opens resolved tickets.
 */
export class ZernioTransformer extends BaseTransformer<unknown, NormalizedData[]> {
  constructor(
    private readonly facebook = new FacebookTransformer(),
    private readonly instagram = new InstagramTransformer(),
  ) {
    super();
  }

  async transform(payload: unknown, source?: ExternalSource): Promise<ParseResult<NormalizedData[]>> {
    if (!source) return { success: false, error: 'Missing source for Zernio transform' };
    const item = payload as ZernioItem;

    const delegate =
      source.sourceType === ExternalSourcePlatform.FACEBOOK
        ? this.facebook
        : source.sourceType === ExternalSourcePlatform.INSTAGRAM
          ? this.instagram
          : null;
    if (!delegate) {
      return { success: false, error: `Zernio source has unsupported type ${source.sourceType}` };
    }

    const result = await delegate.transform(item, source);
    if (!result.success || !result.data) return result;

    const target = item.zernioReplyTarget;
    const data = target
      ? result.data.map((normalized) => ({ ...normalized, externalThreadId: encodeZernioThread(target) }))
      : result.data;

    const fresh = await this.withoutStored(source.id, data);
    return { success: true, data: fresh };
  }

  private async withoutStored(sourceId: string, data: NormalizedData[]): Promise<NormalizedData[]> {
    // An edit updates a stored message on purpose.
    const inserts = data.filter((normalized) => !normalized.emailData?.updateExisting);
    if (inserts.length === 0) return data;
    const stored = await db.externalMessage.findMany({
      where: { externalSourceId: sourceId, externalId: { in: inserts.map((normalized) => normalized.externalId) } },
      select: { externalId: true },
    });
    const storedIds = new Set(stored.map((message) => message.externalId));
    return data.filter(
      (normalized) => normalized.emailData?.updateExisting || !storedIds.has(normalized.externalId),
    );
  }
}
