import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { BookmarkEntityType } from '../../../enums.js';
import { clawPage, commaList, dateish, queryFlag } from '../../claw-query.js';

// ── Users and the caller's own items for Claw (/users/claw), app login ──
// Each model is read on the read replica with its own read ACL and the caller's workspace. A bookmark
// answers its target's id; the messages, conversations, tickets and canvas routes serve the target.

/** The most ids one directory call takes (the URL stays short); claw's client sends more in batches. */
const MAX_IDS = 200;

const directoryUser = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  displayName: z.string().nullable(),
  status: z.string(),
  userType: z.string(),
  role: z.string(),
  workspaceId: z.string(),
  picture: z.string().nullable(),
  createdAt: dateish,
  lastActiveAt: dateish.nullable(),
  leftAt: dateish.nullable(),
  statusEmoji: z.string().nullable(),
  statusContent: unreadableString().nullable(),
});

/** `/users/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * The workspace directory: by `ids`, `q` (part of a name or email, any case),
   * the members of a user group (`groupId`) and `status`; departed users are included unless
   * `status=ACTIVE`. Sorted by `sort` (`order`, default asc), else by id.
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      q: z.string().trim().min(1).max(200).optional(),
      ids: commaList(MAX_IDS).optional(),
      groupId: z.string().min(1).optional(),
      status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
      sort: z.enum(['name', 'createdAt', 'lastActiveAt']).optional(),
      order: z.enum(['asc', 'desc']).default('asc'),
      ...clawPage(500, 100),
    }),
    response: z.object({ users: z.array(directoryUser) }),
  },
  /** The caller's bookmarks (not deleted), newest first; each names its target by type and id. */
  myBookmarks: {
    method: 'GET',
    path: '/me/bookmarks',
    query: z.object({ entityType: z.nativeEnum(BookmarkEntityType).optional(), completed: queryFlag.optional(), ...clawPage(100, 50) }),
    response: z.object({
      bookmarks: z.array(
        z.object({ id: z.string(), entityType: z.string(), entityId: z.string(), isCompleted: z.boolean(), createdAt: dateish }),
      ),
    }),
  },
  /**
   * The caller's scheduled (recurring) sends, last changed first. `daysOfWeek` is "0,…,6"
   * (0 = Sunday) or "-" for a monthly schedule (`monthlyMode`, `monthlyValue`); `scheduledTime` is HH:mm UTC.
   */
  myScheduledMessages: {
    method: 'GET',
    path: '/me/scheduled-messages',
    query: z.object({ channelId: z.string().min(1).optional(), ...clawPage(100, 50) }),
    response: z.object({
      scheduledMessages: z.array(
        z.object({
          id: z.string(),
          channelId: z.string(),
          title: unreadableString(),
          messageContent: unreadableString(),
          daysOfWeek: z.string(),
          monthlyMode: z.string().nullable(),
          monthlyValue: z.number().nullable(),
          scheduledTime: z.string(),
          isActive: z.boolean(),
          updatedAt: dateish,
        }),
      ),
    }),
  },
  /** The caller's chat-message drafts, last changed first. */
  myDrafts: {
    method: 'GET',
    path: '/me/drafts',
    query: z.object(clawPage(100, 50)),
    response: z.object({
      drafts: z.array(
        z.object({
          id: z.string(),
          channelId: z.string(),
          conversationId: z.string().nullable(),
          content: unreadableString(),
          hasAttachment: z.boolean(),
          updatedAt: dateish,
        }),
      ),
    }),
  },
  /** The caller's Desk email drafts, last changed first. */
  myEmailDrafts: {
    method: 'GET',
    path: '/me/email-drafts',
    query: z.object({ channelId: z.string().min(1).optional(), ...clawPage(100, 50) }),
    response: z.object({
      emailDrafts: z.array(
        z.object({
          id: z.string(),
          channelId: z.string(),
          conversationId: z.string().nullable(),
          draftContent: unreadableString(),
          autoDraftStatus: z.string().nullable(),
          updatedAt: dateish,
        }),
      ),
    }),
  },
  /**
   * The board views the caller can read (their own, public, or shared with them or a channel
   * of theirs), starred first then last changed, each with its stored filter rows. `contextId`
   * is the board; `name` matches part of the name, any case.
   */
  mySavedViews: {
    method: 'GET',
    path: '/me/saved-views',
    query: z.object({
      contextId: z.string().min(1).optional(),
      name: z.string().trim().min(1).max(200).optional(),
      starredOnly: queryFlag.optional(),
      ...clawPage(100, 50),
    }),
    response: z.object({
      views: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          userId: z.string(),
          contextId: z.string(),
          visibility: z.string(),
          isStarred: z.boolean(),
          updatedAt: dateish,
          filters: z.array(z.object({ entityName: z.string(), fieldName: z.string(), fieldValue: z.string() })),
        }),
      ),
    }),
  },
});
