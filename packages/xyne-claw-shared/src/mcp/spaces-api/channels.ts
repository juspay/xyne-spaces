/**
 * Spaces' channel reads for Claw (/api/channels/claw): the channels and members the caller can
 * see, with the caller's ACL on each read.
 */

import type { SpacesAuthContext } from "../xyne-spaces-client.js";
import { byIdChunks, clawGet, queryString } from "./read.js";

/** A channel member; `name` and `email` are null when the caller cannot see the user. */
export interface SpacesChannelMember {
  channelId: string;
  userId: string;
  role: string;
  name: string | null;
  email: string | null;
}

export interface SpacesChannel {
  id: string;
  name: string;
  description: string | null;
  /** DEFAULT, EMAIL, SUPPORT, SLACK, APP. */
  type: string;
  /** DEFAULT, DM, TICKET, DOCUMENT, GROUP_DM. */
  scopeType: string;
  visibility: string;
  isArchived: boolean;
  createdBy: string;
  creator: { name: string; email: string } | null;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  memberCount: number;
  /** With `members` > 0. */
  members?: SpacesChannelMember[];
  /** With `latestConversation`. */
  latestConversationId?: string | null;
}

export interface SpacesChannelLabel {
  id: string;
  name: string;
  scopeType: string;
  type: string;
  visibility: string;
}

export interface ListChannelsParams {
  /** At most 200. */
  ids?: string[];
  /** At least 8 characters. */
  idPrefix?: string;
  /** Case-insensitive substring. */
  name?: string;
  description?: string;
  visibility?: "PUBLIC" | "PRIVATE";
  scopeType?: string[];
  excludeScopeType?: string[];
  type?: string[];
  archived?: boolean;
  /** Channels this user is a member of. */
  memberUserId?: string;
  /** Channels with a member whose name contains this. */
  memberName?: string;
  orderBy?: "lastActivityAt" | "createdAt" | "name";
  sortOrder?: "asc" | "desc";
  /** Default 100, at most 500 (100 with `members` or `latestConversation`). */
  limit?: number;
  offset?: number;
  /** Members to list per channel, at most 100 (default none). */
  members?: number;
  membersOffset?: number;
  latestConversation?: boolean;
}

/** Info lookups go in chunks, to keep each URL short. */
const INFO_CHUNK = 100;

/** One page of the channels the caller can see (GET /api/channels/claw). */
export async function listChannels(
  params: ListChannelsParams = {},
  auth?: SpacesAuthContext,
): Promise<{ channels: SpacesChannel[]; hasMore: boolean }> {
  // No ids is no channels, never every channel.
  if (params.ids && params.ids.length === 0) return { channels: [], hasMore: false };
  const path = `/api/channels/claw${queryString({ ...params })}`;
  return (await clawGet(path, auth)) as { channels: SpacesChannel[]; hasMore: boolean };
}

/** The labels of the given channels the caller can see (GET /api/channels/claw/info), any number of ids. */
export function channelInfo(ids: Iterable<string>, auth?: SpacesAuthContext): Promise<SpacesChannelLabel[]> {
  return byIdChunks<SpacesChannelLabel>("/api/channels/claw/info", "ids", ids, INFO_CHUNK, "channels", auth);
}
