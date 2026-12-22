/**
 * Gmail attachment pre-fetch, sealed.
 *
 * The message is held only sealed, with its attachments as facts (fact `gmailMessage`: mime type, size,
 * Content-ID, extension, attachment id; never a name or bytes). Each attachment is stored as the
 * workspace's storage container without the backend opening it: an `attachmentId` part through the
 * gateway's file answer (GoogleService.getAttachment), a small inline (`cid:`) part from the sealed
 * message (compose `gmailMessageText` part `attachmentData`). Its name stays sealed (part
 * `attachmentName`). The lot goes to `downloadAttachmentsForSource` for the storage pipeline.
 */

import { gmailMessageTextTemplate, type GmailAttachmentFacts, type UnreadableString } from '@xyne/spec';
import { GoogleService, getHttpStatus, isRetryableGmailError } from '@/services/googleService';
import {
  ExternalAttachmentService,
  ExternalAttachment,
  DownloadedAttachment,
} from '@/services/externalAttachmentService';
import { composeBatch } from '@/services/encryption/unreadableBuilder';
import { logger } from '@/utils/logger';

const ATTACHMENT_CONCURRENCY = 3;

async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i]!) };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Each attachment's sealed name, and an inline one's sealed bytes, in one compose call. */
async function sealedParts(
  message: UnreadableString,
  parts: GmailAttachmentFacts[],
  workspaceId: string,
): Promise<Array<{ name: UnreadableString; data: UnreadableString | null }>> {
  const requests = parts.flatMap(att => [
    { template: gmailMessageTextTemplate, inputs: { message, part: 'attachmentName' as const, index: att.index } },
    ...(att.inline ? [{ template: gmailMessageTextTemplate, inputs: { message, part: 'attachmentData' as const, index: att.index } }] : []),
  ]);
  const results = await composeBatch(requests, { workspaceId });
  let at = 0;
  const value = (i: number): UnreadableString => {
    const result = results[i];
    if (!result || result.unchanged) throw new Error('compose answered no attachment part');
    return result.value;
  };
  return parts.map(att => {
    const name = value(at++);
    const data = att.inline ? value(at++) : null;
    return { name, data };
  });
}

/** The egress gateway's file answer cap (transit-proxy MAX_FILE_BYTES). */
const MAX_SEALED_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export async function preDownloadGmailAttachments(params: {
  googleService: GoogleService;
  messageId: string;
  /** The whole message, sealed (GoogleService.getMessageById). */
  message: UnreadableString;
  /** Fact `gmailMessage`'s attachments. */
  attachments: GmailAttachmentFacts[];
  workspaceId: string;
  sourceName: string;
}): Promise<DownloadedAttachment[]> {
  const { googleService, messageId, message, attachments: parts, workspaceId, sourceName } = params;
  const wanted = parts.filter(att => {
    if (!att.inline && !att.attachmentId) return false;
    // The gateway answers a file up to 25 MB (Gmail's own limit): a larger one is not fetched, sealed or uploaded.
    if (att.size > MAX_SEALED_ATTACHMENT_BYTES) {
      logger.warn(`[GoogleAttachments] attachment ${att.index} is ${att.size} bytes, over ${MAX_SEALED_ATTACHMENT_BYTES}: ingesting without it`);
      return false;
    }
    return true;
  });
  if (wanted.length === 0) return [];

  const sealed = await sealedParts(message, wanted, workspaceId);

  const results = await mapWithLimit(
    wanted.map((att, i) => ({ att, ...sealed[i]! })),
    ATTACHMENT_CONCURRENCY,
    async ({ att, name, data }): Promise<ExternalAttachment | null> => {
      const file = data
        ? { kind: 'value' as const, value: data }
        : att.attachmentId
          ? await googleService.getAttachment(messageId, att.attachmentId)
          : null;
      if (!file) return null;
      return {
        // Not read for a sealed file (its name is `sealed.name`); what logs show.
        fileName: `attachment ${att.index}`,
        mimeType: att.mimeType,
        size: att.size,
        ...(att.contentId && { contentId: att.contentId }),
        sealed: { file, name, extension: att.extension, workspaceId },
        metadata: data ? { isInline: true } : { gmailAttachmentId: att.attachmentId },
      };
    },
  );

  const stillThrottled = results.find(
    r => r.status === 'rejected' && isRetryableGmailError(r.reason),
  );
  if (stillThrottled?.status === 'rejected') {
    throw stillThrottled.reason;
  }

  const attachments = results.flatMap((r, i) => {
    if (r.status === 'fulfilled') return r.value ? [r.value] : [];
    logger.warn(
      `[GoogleAttachments] attachment ${wanted[i]?.index} unavailable (status ${getHttpStatus(r.reason) ?? 'unknown'}) — ingesting without it`,
    );
    return [];
  });

  if (attachments.length === 0) return [];
  return new ExternalAttachmentService().downloadAttachmentsForSource(sourceName, attachments);
}
