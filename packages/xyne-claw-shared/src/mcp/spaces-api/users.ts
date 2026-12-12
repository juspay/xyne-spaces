/**
 * Typed reads of Spaces users, the caller's activity feed and the caller's own items
 * (/api/users/claw/..., /api/activity/claw). Each read is scoped by Spaces to what the caller can
 * see; the `/me` reads and the activity feed are always the caller's own. Times are ISO strings.
 */
import type { SpacesAuthContext } from "../xyne-spaces-client.js";
import { chunks, clawGet, queryString } from "./read.js";

/** A workspace directory entry. `statusContent` is sealed in Spaces (it comes back decrypted). */
export interface SpacesDirectoryUser {
  id: string;
  name: string;
  email: string;
  displayName: string | null;
  /** ACTIVE or INACTIVE. */
  status: string;
  /** USER or BOT. */
  userType: string;
  role: string;
  workspaceId: string;
  picture: string | null;
  createdAt: string;
  lastActiveAt: string | null;
  leftAt: string | null;
  statusEmoji: string | null;
  statusContent: string | null;
}

export interface ListUsersParams {
  /** Part of a name or an email, any case. */
  q?: string | undefined;
  /** At most 200 (getUsersByIds takes any number). */
  ids?: string[] | undefined;
  /** The members of this user group. */
  groupId?: string | undefined;
  status?: "ACTIVE" | "INACTIVE" | undefined;
  /** Without it, by id. */
  sort?: "name" | "createdAt" | "lastActiveAt" | undefined;
  order?: "asc" | "desc" | undefined;
  /** 1-500, default 100. */
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface SpacesActivity {
  id: string;
  actorAction: string;
  actorId: string;
  /** PENDING, ACTIONABLE, FYI, ... */
  classification: string;
  isRead: boolean;
  createdAt: string;
  channelId: string | null;
  conversationId: string | null;
  messageId: string | null;
  ticketId: string | null;
}

export interface ListMyActivityParams {
  /** actorAction values (any of them), e.g. a feed tab's set; at most 100. */
  actions?: string[] | undefined;
  classification?: string | undefined;
  unreadOnly?: boolean | undefined;
  /** createdAt ≥ from. */
  from?: Date | string | undefined;
  /** createdAt ≤ to. */
  to?: Date | string | undefined;
  /** By createdAt, default desc. */
  order?: "asc" | "desc" | undefined;
  /** 1-500, default 100. */
  limit?: number | undefined;
  offset?: number | undefined;
}

/** A page of one of the caller's item lists: 1-100 (default 50) from `offset`. */
export interface MyItemsPage {
  limit?: number | undefined;
  offset?: number | undefined;
}

/** A bookmark names its target; the messages, conversations, tickets and canvas reads serve it. */
export interface SpacesBookmark {
  id: string;
  /** MESSAGE, CONVERSATION, TICKET or CANVAS. */
  entityType: string;
  entityId: string;
  isCompleted: boolean;
  createdAt: string;
}

/** `title` and `messageContent` are sealed in Spaces (they come back decrypted). */
export interface SpacesScheduledMessage {
  id: string;
  channelId: string;
  title: string;
  messageContent: string;
  /** "0,1,…,6" (0 = Sunday), or "-" for a monthly schedule (`monthlyMode`, `monthlyValue`). */
  daysOfWeek: string;
  monthlyMode: string | null;
  monthlyValue: number | null;
  /** HH:mm, UTC. */
  scheduledTime: string;
  isActive: boolean;
  updatedAt: string;
}

/** `content` is sealed in Spaces (it comes back decrypted). */
export interface SpacesDraft {
  id: string;
  channelId: string;
  conversationId: string | null;
  content: string;
  hasAttachment: boolean;
  updatedAt: string;
}

/** `draftContent` is sealed in Spaces (it comes back decrypted). */
export interface SpacesEmailDraft {
  id: string;
  channelId: string;
  conversationId: string | null;
  draftContent: string;
  autoDraftStatus: string | null;
  updatedAt: string;
}

/** A saved board view with its stored filter rows. `contextId` is the board. */
export interface SpacesSavedView {
  id: string;
  name: string;
  /** Its owner: someone else's when it is public or shared with the caller. */
  userId: string;
  contextId: string;
  visibility: string;
  isStarred: boolean;
  updatedAt: string;
  filters: Array<{ entityName: string; fieldName: string; fieldValue: string }>;
}

/** Ids per directory call: the route takes at most 200. */
const DIRECTORY_CHUNK = 200;

/** One page of the workspace directory. An empty `ids` list matches nobody. */
export async function listUsers(params: ListUsersParams, auth?: SpacesAuthContext): Promise<SpacesDirectoryUser[]> {
  if (params.ids?.length === 0) return [];
  return (await clawGet<{ users: SpacesDirectoryUser[] }>(`/api/users/claw${queryString({ ...params })}`, auth)).users;
}

/** The users of `ids` the caller can see (any number of ids; unseen ones are left out). */
export async function getUsersByIds(ids: Iterable<string>, auth?: SpacesAuthContext): Promise<SpacesDirectoryUser[]> {
  const pages = await Promise.all(chunks(ids, DIRECTORY_CHUNK).map((part) => listUsers({ ids: part, limit: part.length }, auth)));
  return pages.flat();
}

/** One page of the caller's activity feed. */
export async function listMyActivity(params: ListMyActivityParams, auth?: SpacesAuthContext): Promise<SpacesActivity[]> {
  return (await clawGet<{ activities: SpacesActivity[] }>(`/api/activity/claw${queryString({ ...params })}`, auth)).activities;
}

/** One page of the caller's bookmarks (not deleted), newest first. */
export async function listMyBookmarks(
  params: MyItemsPage & { entityType?: "MESSAGE" | "CONVERSATION" | "TICKET" | "CANVAS" | undefined; completed?: boolean | undefined },
  auth?: SpacesAuthContext,
): Promise<SpacesBookmark[]> {
  return (await clawGet<{ bookmarks: SpacesBookmark[] }>(`/api/users/claw/me/bookmarks${queryString({ ...params })}`, auth)).bookmarks;
}

/** One page of the caller's scheduled sends, last changed first. */
export async function listMyScheduledMessages(
  params: MyItemsPage & { channelId?: string | undefined },
  auth?: SpacesAuthContext,
): Promise<SpacesScheduledMessage[]> {
  const path = `/api/users/claw/me/scheduled-messages${queryString({ ...params })}`;
  return (await clawGet<{ scheduledMessages: SpacesScheduledMessage[] }>(path, auth)).scheduledMessages;
}

/** One page of the caller's chat-message drafts, last changed first. */
export async function listMyDrafts(params: MyItemsPage, auth?: SpacesAuthContext): Promise<SpacesDraft[]> {
  return (await clawGet<{ drafts: SpacesDraft[] }>(`/api/users/claw/me/drafts${queryString({ ...params })}`, auth)).drafts;
}

/** One page of the caller's Desk email drafts, last changed first. */
export async function listMyEmailDrafts(
  params: MyItemsPage & { channelId?: string | undefined },
  auth?: SpacesAuthContext,
): Promise<SpacesEmailDraft[]> {
  const path = `/api/users/claw/me/email-drafts${queryString({ ...params })}`;
  return (await clawGet<{ emailDrafts: SpacesEmailDraft[] }>(path, auth)).emailDrafts;
}

/** One page of the board views the caller can read, starred first then last changed, with their filters. */
export async function listMySavedViews(
  params: MyItemsPage & { contextId?: string | undefined; name?: string | undefined; starredOnly?: boolean | undefined },
  auth?: SpacesAuthContext,
): Promise<SpacesSavedView[]> {
  return (await clawGet<{ views: SpacesSavedView[] }>(`/api/users/claw/me/saved-views${queryString({ ...params })}`, auth)).views;
}
