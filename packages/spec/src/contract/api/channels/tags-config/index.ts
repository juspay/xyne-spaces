import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { TagsConfigShapeSchema } from '../../../types.js';
import { unreadableString } from '../../../../core/unreadable-string.js';

const categoryConfig = z.object({
  method: z.enum(['manual', 'llm']),
  color: z.string().optional(),
  count: z.number().optional(),
  tags: z.array(z.string()).optional(),
  is_new_tag_allowed: z.boolean().optional(),
  blacklist: z.array(z.string()).optional(),
  prompt: z.string().optional(),
});

// ── A channel's desk tag-generation config (/channels/:channelId/tags-config) ──

const channelId = z.object({ channelId: z.string().min(1) });

/** `/channels/:channelId/tags-config`: a channel's desk tag-generation config. Key order is the mount order. */
export const tagsConfig = route('/:channelId/tags-config', {
  get: {
    method: 'GET',
    path: '',
    params: channelId,
    response: z.object({ categories: z.record(z.string(), categoryConfig), isDefault: z.boolean() }),
  },
  /** Replaces the categories. Desk owner, channel admin or channel creator only. */
  update: {
    method: 'POST',
    path: '',
    params: channelId,
    body: TagsConfigShapeSchema,
    response: z.object({ categories: z.record(z.string(), categoryConfig) }),
  },
  /** Runs the desk's LLM categories on a sample email; nothing is stored. */
  preview: {
    method: 'POST',
    path: '/preview',
    params: channelId,
    body: z.object({
      subject: z.string({ message: 'subject is required' }).trim().min(1, 'subject is required'),
      body: z.string({ message: 'body is required' }).trim().min(1, 'body is required'),
    }),
    // Each reason is sealed: the backend never reads it; it goes out re-encrypted for the caller.
    response: z.object({ tags: z.array(z.object({ category: z.string(), tag: z.string(), reason: unreadableString().nullable().optional() })) }),
  },
  /** The AI tag categories on the desk's emails. */
  generatedTagCategories: {
    method: 'GET',
    path: '/generated-tag-categories',
    params: channelId,
    response: z.object({ categories: z.array(z.string()) }),
  },
  /** The AI tags of one category on the desk's emails. */
  generatedTags: {
    method: 'GET',
    path: '/generated-tags/:tagCategory',
    params: z.object({ channelId: z.string().min(1), tagCategory: z.string().min(1) }),
    response: z.object({ tags: z.array(z.string()) }),
  },
  /** Conversations with an email carrying any of `tags` (`category:value`). */
  conversationsByTags: {
    method: 'GET',
    path: '/conversations-by-tags',
    params: channelId,
    query: z.object({ tags: z.union([z.string(), z.array(z.string())]).optional() }),
    response: z.object({ conversationIds: z.array(z.string()) }),
  },
  /** AI tags per conversation created in [startMs, endMs] (at most 7 days). Desk owner or channel admin only. */
  generatedTagsByConversation: {
    method: 'GET',
    path: '/generated-tags-by-conversation',
    params: channelId,
    query: z.object({ startMs: z.string().optional(), endMs: z.string().optional() }),
    response: z.object({
      conversations: z.array(z.object({ conversationId: z.string(), tags: z.array(z.object({ category: z.string(), tag: z.string() })) })),
    }),
  },
});
