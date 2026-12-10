import type { Prisma } from '@prisma/client';
import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { controller } from '@/framework/api';

// ─── Users and the caller's own items for Claw (/users/claw/...) ───────────────
// Reads through the caller's ACL and workspace (clawReader). clawReader refuses a call without a
// user, so `user!` below is the caller.

/** Filter rows read across one page of saved views. */
const MAX_VIEW_FILTERS = 1000;

const directorySelect = {
  id: true,
  name: true,
  email: true,
  displayName: true,
  status: true,
  userType: true,
  role: true,
  workspaceId: true,
  picture: true,
  createdAt: true,
  lastActiveAt: true,
  leftAt: true,
  statusEmoji: true,
  statusContent: true,
} as const;

/** GET /users/claw: the workspace directory (statusContent is sealed). */
export const clawListUsers = controller(api.users.claw.list, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  // A group's members through the membership rows the caller may read (their own ACL).
  const inGroup: Prisma.UserGroupMappingWhereInput | undefined = query.groupId
    ? await reader.scope<Prisma.UserGroupMappingWhereInput>('userGroupMapping', { userGroupId: query.groupId })
    : undefined;
  const where: Prisma.UserWhereInput = {
    ...(query.ids ? { id: { in: query.ids } } : {}),
    ...(query.q ? { OR: [{ name: { contains: query.q, mode: 'insensitive' } }, { email: { contains: query.q, mode: 'insensitive' } }] } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(inGroup ? { userGroupMappings: { some: inGroup } } : {}),
  };
  // Never-active users last when sorting by recency (Postgres puts nulls first on desc).
  const sorted: Prisma.UserOrderByWithRelationInput[] =
    query.sort === 'lastActiveAt'
      ? [{ lastActiveAt: { sort: query.order, nulls: 'last' } }]
      : query.sort === 'name'
        ? [{ name: query.order }]
        : query.sort === 'createdAt'
          ? [{ createdAt: query.order }]
          : [];
  const users = await reader.db.user.findMany({
    where: await reader.scope('user', where),
    orderBy: [...sorted, { id: 'asc' }],
    take: query.limit,
    skip: query.offset,
    select: directorySelect,
  });
  return { users };
});

/** GET /users/claw/me/bookmarks */
export const clawMyBookmarks = controller(api.users.claw.myBookmarks, async ({ query, user }) => {
  const reader = clawReader(user);
  const where: Prisma.BookmarkWhereInput = {
    userId: user!.id,
    isDeleted: false,
    ...(query.entityType ? { entityType: query.entityType } : {}),
    ...(query.completed !== undefined ? { isCompleted: query.completed } : {}),
  };
  const bookmarks = await reader.db.bookmark.findMany({
    where: await reader.scope('bookmark', where),
    orderBy: [{ createdAt: 'desc' }],
    take: query.limit,
    skip: query.offset,
    select: { id: true, entityType: true, entityId: true, isCompleted: true, createdAt: true },
  });
  return { bookmarks };
});

/** GET /users/claw/me/scheduled-messages (title and messageContent are sealed). */
export const clawMyScheduledMessages = controller(api.users.claw.myScheduledMessages, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const where: Prisma.ScheduledMessageWhereInput = {
    createdBy: user!.id,
    ...(query.channelId ? { channelId: query.channelId } : {}),
  };
  const scheduledMessages = await reader.db.scheduledMessage.findMany({
    where: await reader.scope('scheduledMessage', where),
    orderBy: [{ updatedAt: 'desc' }],
    take: query.limit,
    skip: query.offset,
    select: {
      id: true,
      channelId: true,
      title: true,
      messageContent: true,
      daysOfWeek: true,
      monthlyMode: true,
      monthlyValue: true,
      scheduledTime: true,
      isActive: true,
      updatedAt: true,
    },
  });
  return { scheduledMessages };
});

/** GET /users/claw/me/drafts (content is sealed). */
export const clawMyDrafts = controller(api.users.claw.myDrafts, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const where: Prisma.DraftMessageWhereInput = { userId: user!.id };
  const drafts = await reader.db.draftMessage.findMany({
    where: await reader.scope('draftMessage', where),
    orderBy: [{ updatedAt: 'desc' }],
    take: query.limit,
    skip: query.offset,
    select: { id: true, channelId: true, conversationId: true, content: true, hasAttachment: true, updatedAt: true },
  });
  return { drafts };
});

/** GET /users/claw/me/email-drafts (draftContent is sealed). */
export const clawMyEmailDrafts = controller(api.users.claw.myEmailDrafts, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const where: Prisma.EmailDraftWhereInput = {
    userId: user!.id,
    ...(query.channelId ? { channelId: query.channelId } : {}),
  };
  const emailDrafts = await reader.db.emailDraft.findMany({
    where: await reader.scope('emailDraft', where),
    orderBy: [{ updatedAt: 'desc' }],
    take: query.limit,
    skip: query.offset,
    select: { id: true, channelId: true, conversationId: true, draftContent: true, autoDraftStatus: true, updatedAt: true },
  });
  return { emailDrafts };
});

/** GET /users/claw/me/saved-views: the views, then their filter rows (read with their own ACL). */
export const clawMySavedViews = controller(api.users.claw.mySavedViews, async ({ query, user }) => {
  const reader = clawReader(user);
  const where: Prisma.SavedUserConfigurationWhereInput = {
    ...(query.contextId ? { contextId: query.contextId } : {}),
    ...(query.name ? { name: { contains: query.name, mode: 'insensitive' } } : {}),
    ...(query.starredOnly ? { isStarred: true } : {}),
  };
  const views = await reader.db.savedUserConfiguration.findMany({
    where: await reader.scope('savedUserConfiguration', where),
    orderBy: [{ isStarred: 'desc' }, { updatedAt: 'desc' }],
    take: query.limit,
    skip: query.offset,
    select: { id: true, name: true, userId: true, contextId: true, visibility: true, isStarred: true, updatedAt: true },
  });
  if (views.length === 0) return { views: [] };

  const valuesWhere: Prisma.SavedUserConfigurationValueWhereInput = { configId: { in: views.map((view) => view.id) } };
  const values = await reader.db.savedUserConfigurationValue.findMany({
    where: await reader.scope('savedUserConfigurationValue', valuesWhere),
    orderBy: [{ createdAt: 'asc' }],
    take: MAX_VIEW_FILTERS,
    select: { configId: true, entityName: true, fieldName: true, fieldValue: true },
  });
  const filters = new Map<string, { entityName: string; fieldName: string; fieldValue: string }[]>();
  for (const { configId, ...filter } of values) filters.set(configId, [...(filters.get(configId) ?? []), filter]);
  return { views: views.map((view) => ({ ...view, filters: filters.get(view.id) ?? [] })) };
});
