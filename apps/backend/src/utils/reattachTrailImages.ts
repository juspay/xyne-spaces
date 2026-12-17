import { storageService } from '@/services/storage/index';
import { logger } from '@/utils/logger';
import type { UnreadableString } from '@xyne/spec';
import type { OutgoingAttachment } from '@/integrations/core/baseMailReplySender';

interface PriorAttachmentRow {
  id: string;
  url: string;
  /** Sealed (MessageAttachment.originalFilename): it goes into the mail as it is. */
  originalFilename: UnreadableString | string;
  mimetype: string;
  metadata: unknown;
}

/**
 * The prior attachments a reply's `cid:` images (`cids`: imgCids of the reply's own HTML plus the
 * quoted mail's `imgCids` fact, as the body is sealed) point at, as inline attachments to send again.
 */
export const reattachTrailImages = async (params: {
  cids: Iterable<string>;
  excludeCids: Iterable<string>;
  priorAttachments: PriorAttachmentRow[];
}): Promise<OutgoingAttachment[]> => {
  const { cids, excludeCids, priorAttachments } = params;

  const wantedCids = new Set(cids);
  const skip = new Set(excludeCids);
  for (const cid of skip) wantedCids.delete(cid);
  if (wantedCids.size === 0) return [];

  const cidToRow = new Map<string, PriorAttachmentRow>();
  for (const row of priorAttachments) {
    const meta = row.metadata as { contentId?: string } | null | undefined;
    if (meta?.contentId && wantedCids.has(meta.contentId) && !cidToRow.has(meta.contentId)) {
      cidToRow.set(meta.contentId, row);
    }
  }

  if (cidToRow.size === 0) return [];

  const fetched = await Promise.allSettled(
    [...cidToRow.entries()].map(async ([cid, row]) => {
      const content = await storageService.getFileBuffer(row.url);
      return {
        name: row.originalFilename,
        contentType: row.mimetype,
        content,
        cid,
        isInline: true,
      } satisfies OutgoingAttachment;
    }),
  );

  const out: OutgoingAttachment[] = [];
  fetched.forEach((res, i) => {
    if (res.status === 'fulfilled') {
      out.push(res.value);
    } else {
      const cid = [...cidToRow.keys()][i];
      logger.warn(
        `[reattachTrailImages] failed to load prior attachment for cid=${cid}: ${res.reason instanceof Error ? res.reason.message : 'unknown'}`,
      );
    }
  });
  return out;
};
