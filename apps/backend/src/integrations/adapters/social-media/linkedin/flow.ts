import type { ExternalSource } from '@prisma/client';
import { BaseFlow } from '@/integrations/core/baseFlow';
import type { IngestionOptions } from '@/integrations/core/types';
import {
  getLinkedInComment,
  getLinkedInOrganizationName,
  getLinkedInPost,
  LinkedInApiError,
  listLinkedInNotifications,
  parseLinkedInCommentUrn,
} from './client';
import {
  LINKEDIN_NOTIFICATION_RETENTION_MS,
  LINKEDIN_POLL_INTERVAL_MS,
  LINKEDIN_SYNC_OVERLAP_MS,
} from './constants';
import { linkedInTokenService } from './tokenService';
import { logger } from '@/utils/logger';

export interface LinkedInInteraction {
  kind: 'comment' | 'mention';
  /** Comment id, or the mentioning post's URN. */
  id: string;
  /** Top-level comment URN for comments (replies included), the post URN for mentions. */
  threadUrn: string;
  postUrn: string;
  isThreadReply: boolean;
  authorUrn?: string;
  authorName?: string;
  text: string;
  occurredAt: Date;
}

/** Deleted, hidden or no longer readable since the notification was raised; nothing left to ingest. */
const isSkippable = (error: unknown): error is LinkedInApiError =>
  error instanceof LinkedInApiError && (error.status === 400 || error.status === 403 || error.status === 404);

export class LinkedInFlow extends BaseFlow {
  private readonly throttled = new Set<string>();
  /** A failed run leaves the cursor in place, so the throttle also counts from the last attempt. */
  private readonly lastAttempt = new Map<string, number>();

  async preprocess(_rawPayload: unknown, source?: ExternalSource, options?: IngestionOptions): Promise<unknown[]> {
    if (!source?.externalIdentifier) throw new Error('LinkedIn source is required');
    const now = Date.now();
    const cursor = source.lastSyncCursor ? Date.parse(source.lastSyncCursor) : Number.NaN;
    const lastRead = Math.max(Number.isFinite(cursor) ? cursor : 0, this.lastAttempt.get(source.id) ?? 0);
    if (!options?.ignoreSyncCursor && now - lastRead < LINKEDIN_POLL_INTERVAL_MS) {
      this.throttled.add(source.id);
      return [];
    }
    const backfill = options?.backfill;
    // A ranged backfill does not cover the gap up to now, so it must not move the cursor either.
    if (backfill) this.throttled.add(source.id);
    else this.throttled.delete(source.id);
    this.lastAttempt.set(source.id, now);

    const retentionFloor = now - LINKEDIN_NOTIFICATION_RETENTION_MS;
    const start = backfill
      ? Math.max(backfill.startDate.getTime(), retentionFloor)
      : options?.ignoreSyncCursor || !Number.isFinite(cursor)
        ? retentionFloor
        : Math.max(cursor - LINKEDIN_SYNC_OVERLAP_MS, retentionFloor);
    const end = backfill ? Math.max(backfill.endDate.getTime(), retentionFloor) : now;
    const organizationUrn = source.externalIdentifier;

    return linkedInTokenService.withAccessToken(source, async (token) => {
      const notifications = await listLinkedInNotifications(token, organizationUrn, { start, end });
      const organizationNames = new Map<string, Promise<string | undefined>>([
        [organizationUrn, Promise.resolve(source.displayName)],
      ]);
      const authorName = (urn?: string) => {
        if (!urn?.startsWith('urn:li:organization:')) return undefined;
        if (!organizationNames.has(urn)) {
          organizationNames.set(
            urn,
            getLinkedInOrganizationName(token, urn.slice(urn.lastIndexOf(':') + 1)).catch(() => undefined),
          );
        }
        return organizationNames.get(urn);
      };

      const interactions: LinkedInInteraction[] = [];
      for (const notification of notifications) {
        const activity = notification.generatedActivity;
        if (!activity) continue;
        try {
          if (notification.action === 'COMMENT') {
            const parsed = parseLinkedInCommentUrn(activity);
            if (!parsed) continue;
            const comment = await getLinkedInComment(token, parsed.threadUrn, parsed.commentId);
            if (comment.actor === organizationUrn || !comment.message?.text) continue;
            const commentUrn = comment.commentUrn ?? activity;
            interactions.push({
              kind: 'comment',
              id: comment.id ?? parsed.commentId,
              threadUrn: comment.parentComment ?? commentUrn,
              postUrn: notification.sourcePost ?? comment.object ?? parsed.threadUrn,
              isThreadReply: !!comment.parentComment,
              authorUrn: comment.actor,
              authorName: await authorName(comment.actor),
              text: comment.message.text,
              occurredAt: new Date(comment.created?.time ?? notification.lastModifiedAt ?? now),
            });
          } else if (notification.action === 'SHARE_MENTION') {
            const post = await getLinkedInPost(token, activity);
            if (post.author === organizationUrn || !post.commentary) continue;
            interactions.push({
              kind: 'mention',
              id: activity,
              threadUrn: activity,
              postUrn: activity,
              isThreadReply: false,
              authorUrn: post.author,
              authorName: await authorName(post.author),
              text: post.commentary,
              occurredAt: new Date(post.createdAt ?? notification.lastModifiedAt ?? now),
            });
          }
        } catch (error) {
          if (!isSkippable(error)) throw error;
          if (error.status !== 404) {
            logger.warn('[LinkedInFlow] Skipped unreadable notification', {
              sourceId: source.id,
              action: notification.action,
              generatedActivity: activity,
              status: error.status,
            });
          }
        }
      }
      return interactions;
    });
  }

  /** Throttled and ranged-backfill runs leave the cursor where it was. */
  resolveNextCursor(source: ExternalSource, syncStartedAt: Date): string | null {
    if (this.throttled.delete(source.id)) return null;
    return syncStartedAt.toISOString();
  }
}

export const linkedInFlow = new LinkedInFlow();
