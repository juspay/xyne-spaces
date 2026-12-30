/**
 * Spaces messages and attachments, read through their Claw routes (/api/messages/claw,
 * /api/attachments/claw): typed reads with the caller's ACL of the
 * `message` and `messageAttachment` models. Deleted rows never come back.
 */

import type { SpacesAuthContext } from "../xyne-spaces-client.js";
import { chunks, clawGet, orNull, queryString } from "./read.js";

/** A message as /messages/claw answers it. */
export interface ClawMessage {
  messageId: string;
  conversationId: string;
  senderId: string;
  /** The stored rich-text HTML (sealed in Spaces). */
  content: string | null;
  msgType: string;
  hasAttachment: boolean;
  edited: boolean;
  createdAt: string;
  /** Who reacted with what, as stored (`:::reactions\n<emoji>: [userId,…]\n:::`). */
  reactions_md: string | null;
}

/** Which messages: at least one of `conversationId`, `ids` or `senderId`. */
export interface ClawMessageFilters {
  /** Messages of these conversations; more than 100 are split over several calls where noted. */
  conversationId?: string | string[] | undefined;
  /** At most 100 (see getClawMessagesByIds for more). */
  ids?: string[] | undefined;
  senderId?: string | undefined;
  /** Leave out this sender's messages. */
  excludeSenderId?: string | undefined;
  hasAttachment?: boolean | undefined;
  /** USER, BOT, SYSTEM, FORWARDED: matches any. */
  msgType?: string[] | undefined;
  /** Sent at or after. */
  createdFrom?: string | Date | undefined;
  /** Sent strictly after. */
  createdAfter?: string | Date | undefined;
  /** Sent at or before. */
  createdTo?: string | Date | undefined;
}

export interface ClawPage {
  /** By time, then id: asc (default) or desc. */
  sort?: "asc" | "desc" | undefined;
  /** 1–500, default 100. */
  limit?: number | undefined;
  offset?: number | undefined;
}

/** An attachment's details as /attachments/claw answers them (its bytes: clawAttachmentDownloadPath). */
export interface ClawAttachment {
  id: string;
  /** CHAT (entityId is the message), TICKET, EMAIL, … */
  entityType: string;
  entityId: string;
  conversationId: string | null;
  /** Sealed in Spaces. */
  originalFilename: string | null;
  mimetype: string;
  size: number;
  uploadedByUserId: string;
  createdAt: string;
}

/** Attachments matching any of the selectors. */
export interface ClawAttachmentFilters {
  /** The thread's files: rows stamped with it and rows on its messages. */
  conversationId?: string | undefined;
  /** Message, ticket or email ids; at most 100. */
  entityId?: string | string[] | undefined;
  /** At most 100. */
  ids?: string[] | undefined;
}

/** The most ids one call carries (they ride in the URL). */
const MAX_IDS = 100;
/** The largest page the routes answer. */
const MAX_PAGE = 500;

/** An id list given empty matches nothing: answered here, never sent (the route needs one id). */
const emptyList = (...lists: Array<string | string[] | undefined>) => lists.some((l) => Array.isArray(l) && l.length === 0);

/** GET /messages/claw: one page of the matching messages, by time. */
export async function listClawMessages(params: ClawMessageFilters & ClawPage, auth?: SpacesAuthContext): Promise<ClawMessage[]> {
  if (emptyList(params.conversationId, params.ids)) return [];
  return (await clawGet<{ messages: ClawMessage[] }>(`/api/messages/claw${queryString({ ...params })}`, auth)).messages;
}

/** GET /messages/claw/count, summed over calls of at most 100 conversations. */
export async function countClawMessages(filters: ClawMessageFilters, auth?: SpacesAuthContext): Promise<number> {
  if (emptyList(filters.conversationId, filters.ids)) return 0;
  const conversations = typeof filters.conversationId === "string" ? [filters.conversationId] : filters.conversationId;
  let total = 0;
  for (const part of conversations ? chunks(conversations, MAX_IDS) : [undefined]) {
    total += (await clawGet<{ count: number }>(`/api/messages/claw/count${queryString({ ...filters, conversationId: part })}`, auth)).count;
  }
  return total;
}

/** GET /messages/claw/:messageId; null when it is deleted or not readable by the caller. */
export async function getClawMessage(messageId: string, auth?: SpacesAuthContext): Promise<ClawMessage | null> {
  return orNull<ClawMessage>(clawGet(`/api/messages/claw/${encodeURIComponent(messageId)}`, auth));
}

/** The readable ones of these messages, any number of ids (100 per call). */
export async function getClawMessagesByIds(ids: string[], auth?: SpacesAuthContext): Promise<ClawMessage[]> {
  const out: ClawMessage[] = [];
  for (const part of chunks(ids, MAX_IDS)) out.push(...(await listClawMessages({ ids: part, limit: part.length }, auth)));
  return out;
}

/**
 * Every matching message up to `max`, by time (`sort`, default asc): conversation lists over 100
 * are split, each part paged by 500, and the parts merged.
 */
export async function collectClawMessages(
  filters: ClawMessageFilters,
  max: number,
  auth?: SpacesAuthContext,
  sort: "asc" | "desc" = "asc",
): Promise<ClawMessage[]> {
  const conversations = typeof filters.conversationId === "string" ? [filters.conversationId] : filters.conversationId;
  const out: ClawMessage[] = [];
  for (const part of conversations ? chunks(conversations, MAX_IDS) : [undefined]) {
    for (let offset = 0; offset < max; offset += MAX_PAGE) {
      const limit = Math.min(MAX_PAGE, max - offset);
      const page = await listClawMessages({ ...filters, ...(part ? { conversationId: part } : {}), sort, limit, offset }, auth);
      out.push(...page);
      if (page.length < limit) break;
    }
  }
  const dir = sort === "asc" ? 1 : -1;
  out.sort((a, b) => dir * (Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0)));
  return out.slice(0, max);
}

/** GET /attachments/claw: one page of the attachments matching any of the selectors; `total` counts all. */
export async function listClawAttachments(
  params: ClawAttachmentFilters & ClawPage,
  auth?: SpacesAuthContext,
): Promise<{ attachments: ClawAttachment[]; total: number }> {
  // The selectors are alternatives: an empty one adds nothing.
  const entityId = emptyList(params.entityId) ? undefined : params.entityId;
  const ids = emptyList(params.ids) ? undefined : params.ids;
  if (!params.conversationId && !entityId && !ids) return { attachments: [], total: 0 };
  return (await clawGet(`/api/attachments/claw${queryString({ ...params, entityId, ids })}`, auth)) as {
    attachments: ClawAttachment[];
    total: number;
  };
}

/** GET /attachments/claw/:attachmentId/download: an attachment's bytes (spacesFetchBuffer). */
export const clawAttachmentDownloadPath = (attachmentId: string): string => `/api/attachments/claw/${encodeURIComponent(attachmentId)}/download`;

/** GET /attachments/claw/:attachmentId; null when it is deleted or not readable by the caller. */
export async function getClawAttachment(attachmentId: string, auth?: SpacesAuthContext): Promise<ClawAttachment | null> {
  return orNull<ClawAttachment>(clawGet(`/api/attachments/claw/${encodeURIComponent(attachmentId)}`, auth));
}
