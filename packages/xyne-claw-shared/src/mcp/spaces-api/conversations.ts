/**
 * Typed reads of Spaces conversations and desk emails (/api/conversations/claw/..., /api/email/claw/...).
 * Every read is scoped by Spaces to what the caller can see: ids it cannot see are left out.
 */
import type { SpacesAuthContext } from "../xyne-spaces-client.js";
import { byIdChunks, clawGet, queryString } from "./read.js";

/** A conversation's own fields (never its `*_md` copies). Times are ISO strings. */
export type ConversationMeta = {
  conversationId: string;
  channelId: string;
  createdBy: string;
  initialMessageId: string;
  parentMessageId: string | null;
  ticketId: string | null;
  callId: string | null;
  replyCount: number;
  pinned: boolean;
  lastActivityAt: string;
  createdAt: string;
};

export type ConversationListRow = ConversationMeta & {
  /** The opening message's markdown: only with `withInitialMessage`. */
  initialMessageMd?: string | null;
};

export interface ListConversationsParams {
  channelIds?: string[] | undefined;
  callIds?: string[] | undefined;
  pinned?: boolean | undefined;
  /** lastActivityAt ≥ since. */
  since?: Date | string | undefined;
  /** lastActivityAt ≤ until. */
  until?: Date | string | undefined;
  /** lastActivityAt < before (a keyset cursor). */
  before?: Date | string | undefined;
  withInitialMessage?: boolean | undefined;
  /** 1-500, default 50. */
  limit?: number | undefined;
  offset?: number | undefined;
}

/** A desk email. `createdAt` is an ISO string. */
export type EmailRow = {
  id: string;
  type: string;
  subject: string;
  body: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  conversationId: string;
  channelId: string;
  createdAt: string;
};

export type EmailMeta = {
  id: string;
  conversationId: string;
  channelId: string;
};

/** The conversations of `ids` the caller can see (any number of ids). */
export function getConversationsMeta(ids: Iterable<string>, auth?: SpacesAuthContext): Promise<ConversationMeta[]> {
  return byIdChunks<ConversationMeta>("/api/conversations/claw/meta", "ids", ids, 200, "conversations", auth);
}

/** One conversation, or undefined when it does not exist or the caller cannot see it. */
export async function getConversationMeta(
  conversationId: string,
  auth?: SpacesAuthContext,
): Promise<ConversationMeta | undefined> {
  return (await getConversationsMeta([conversationId], auth))[0];
}

/**
 * One page of the caller's conversations, most recently active first (at most 200 channel or call
 * ids). An empty `channelIds` or `callIds` list matches nothing.
 */
export async function listConversations(
  params: ListConversationsParams,
  auth?: SpacesAuthContext,
): Promise<ConversationListRow[]> {
  if (params.channelIds?.length === 0 || params.callIds?.length === 0) return [];
  const { withInitialMessage, ...rest } = params;
  const query = queryString({ ...rest, ...(withInitialMessage ? { withInitialMessage: true } : {}) });
  return (await clawGet<{ conversations: ConversationListRow[] }>(`/api/conversations/claw/list${query}`, auth)).conversations;
}

/** Where each email of `ids` lives, for the ones the caller can see (any number of ids). */
export function getEmailsMeta(ids: Iterable<string>, auth?: SpacesAuthContext): Promise<EmailMeta[]> {
  return byIdChunks<EmailMeta>("/api/email/claw/meta", "ids", ids, 200, "emails", auth);
}

/** One page of a conversation's emails: oldest first (`order: "desc"`: newest first); `limit` 1-500, default 100. */
export async function listConversationEmails(
  conversationId: string,
  opts: { order?: "asc" | "desc" | undefined; limit?: number | undefined; offset?: number | undefined } = {},
  auth?: SpacesAuthContext,
): Promise<EmailRow[]> {
  const path = `/api/email/claw/by-conversation/${encodeURIComponent(conversationId)}${queryString(opts)}`;
  return (await clawGet<{ emails: EmailRow[] }>(path, auth)).emails;
}
