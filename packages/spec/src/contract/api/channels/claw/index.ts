import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { clawPage, commaList, queryFlag } from '../../claw-query.js';

// ── Channels for Claw (/channels/claw), app login ──
// Reads for the Spaces MCP tools and claw-auth: channels and their members, with the caller's ACL
// on each model read and the caller's workspace. Plain columns only (callSummaryPrompt, the one
// sealed channel column, is never answered).

/** A channel member; `name` and `email` are null when the caller cannot see the user. */
const participant = z.object({
  channelId: z.string(),
  userId: z.string(),
  role: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
});

/** A channel's own plain columns; times as ISO strings. */
const channel = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  type: z.string(),
  scopeType: z.string(),
  visibility: z.string(),
  isArchived: z.boolean(),
  createdBy: z.string(),
  /** The creator's name and email; null when the caller cannot see the user. */
  creator: z.object({ name: z.string(), email: z.string() }).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string(),
  /** Members the caller can see (channel_participants rows). */
  memberCount: z.number(),
  /** A page of members by join time, when `members` > 0. */
  members: z.array(participant).optional(),
  /** The most recently active thread, when `latestConversation=true`; null when none was found. */
  latestConversationId: z.string().nullable().optional(),
});

/** `/channels/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * One page of the channels the caller can see, filtered (text filters are case-insensitive
   * substrings; list filters are comma-separated) and sorted (`orderBy`, `sortOrder`, then id).
   */
  list: {
    method: 'GET',
    path: '',
    query: z
      .object({
        ids: commaList(200).optional(),
        /** Ids starting with this (near-miss suggestions for a mistyped id). */
        idPrefix: z.string().trim().min(8).max(64).optional(),
        // Text filters: blank is no filter.
        name: z.string().trim().max(200).optional(),
        description: z.string().trim().max(200).optional(),
        visibility: z.enum(['PUBLIC', 'PRIVATE']).optional(),
        scopeType: commaList(10).optional(),
        excludeScopeType: commaList(10).optional(),
        /** Channel.type (DEFAULT, EMAIL, SUPPORT, SLACK, APP). */
        type: commaList(10).optional(),
        archived: queryFlag.optional(),
        /** Channels this user is a member of. */
        memberUserId: z.string().min(1).max(64).optional(),
        /** Channels with a member whose name contains this. */
        memberName: z.string().trim().max(200).optional(),
        orderBy: z.enum(['lastActivityAt', 'createdAt', 'name']).default('lastActivityAt'),
        sortOrder: z.enum(['asc', 'desc']).default('desc'),
        ...clawPage(500, 100, 10_000),
        /** Members to list per channel (0: none), from `membersOffset`. */
        members: z.coerce.number().int().min(0).max(100).default(0),
        membersOffset: z.coerce.number().int().min(0).max(10_000).default(0),
        latestConversation: queryFlag.optional(),
      })
      // Members and the latest thread are read per channel.
      .refine((query) => (query.members === 0 && !query.latestConversation) || query.limit <= 100, {
        message: 'limit is at most 100 with members or latestConversation',
      }),
    response: z.object({ channels: z.array(channel), hasMore: z.boolean() }),
  },
  /** The labels of the given channels the caller can see (the citation and card lookups). */
  info: {
    method: 'GET',
    path: '/info',
    query: z.object({ ids: commaList(200) }),
    response: z.object({
      channels: z.array(
        z.object({ id: z.string(), name: z.string(), scopeType: z.string(), type: z.string(), visibility: z.string() }),
      ),
    }),
  },
});
