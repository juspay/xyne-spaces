import { storageService } from '@/services/storage/index';
import { logger } from '@/utils/logger';
import type { UnreadableString } from '@xyne/spec';
import { imgCidRefs } from '@xyne/transform';
import type { OutgoingAttachment } from '@/integrations/core/baseMailReplySender';

interface PriorAttachmentRow {
  id: string;
  url: string;
  /** Sealed (MessageAttachment.originalFilename): it goes into the mail as it is. */
  originalFilename: UnreadableString | string;
  mimetype: string;
  metadata: unknown;
}

export const reattachTrailImages = async (params: {
  /** The plain part of the outgoing body (the user's reply). */
  body: string;
  /** The `cid:` images of the sealed quoted trail (the `imgCids` fact of the quoted email's body). */
  quotedCids?: readonly string[];
  excludeCids: Iterable<string>;
  priorAttachments: PriorAttachmentRow[];
}): Promise<OutgoingAttachment[]> => {
  const { body, quotedCids = [], excludeCids, priorAttachments } = params;

  const wantedCids = new Set([...imgCidRefs(body), ...quotedCids]);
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
