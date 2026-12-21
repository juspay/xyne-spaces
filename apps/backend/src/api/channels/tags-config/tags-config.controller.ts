import type { z } from 'zod';
import { ChannelRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { EmailClassificationRepository } from '@/database/repositories/emailClassificationRepository';
import { type AccessCheck, ContractError, controller } from '@/framework/api';
import { DESK_EMAIL_SOURCE_TYPE, DEFAULT_DESK_EMAIL_CONFIG, deskEmailConfigKey, invalidateTagConfigCache, tagService } from '@/tags';
import { TagsConfigShapeSchema } from '@/tags';
import { generateLlmTags } from '@/tags/generators/llm';
import { tagRepository } from '@/database/repositories/tagRepository';
import { canViewDeskInsights } from '@/utils/channelMembership';
import { internal } from '../../settings.helpers';

// ─── A channel's desk tag-generation config ─────────────────────────────────

const channelParticipantRepo = new ChannelParticipantRepository();
const channelRepo = new ChannelRepository();
const classificationRepo = new EmailClassificationRepository();

/**
 * Access to a channel's tag-generation config, as the controller's assertAccess: a member of the
 * channel; with `manage`, also the channel's admin or creator or the desk owner. Hands the
 * handler the caller's id and workspace.
 */
export function deskTagsAccess(options: { manage: boolean }): AccessCheck<{ userId: string; workspaceId: string }> {
  return async ({ params, user }) => {
    const channelId = (params as { channelId: string }).channelId;
    const userId = user?.id;
    const workspaceId = user?.workspaceId;
    if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthorized' });

    const channel = await channelRepo.findById(channelId);
    if (!channel || channel.workspaceId !== workspaceId) throw new ContractError(404, { error: 'Channel not found' });

    // Single query gives membership + role together
    const participant = await channelParticipantRepo.findParticipant(channelId, userId);
    if (!participant) throw new ContractError(403, { error: 'Not a member of this channel' });

    if (options.manage) {
      const allowed =
        participant.role === ChannelRole.ADMIN || // channel admin
        channel.createdBy === userId || // channel creator
        (await classificationRepo.findRawPreferenceByChannelId(channelId))?.ownerUserId === userId; // desk owner
      if (!allowed) {
        throw new ContractError(403, { error: 'Only the desk owner or a channel admin can manage tag generation config' });
      }
    }
    return { userId, workspaceId };
  };
}

/** GET /channels/:channelId/tags-config: the desk-email tag-generation categories (the default when none is saved). */
export const getChannelTagsConfig = controller(api.channels.tagsConfig.get, { checks: { tags: deskTagsAccess({ manage: false }) } }, async (input) => {
  const { channelId } = input.params;
  try {
    const config = await tagService.getConfig(deskEmailConfigKey(channelId));
    if (!config) return { categories: DEFAULT_DESK_EMAIL_CONFIG.categories, isDefault: true };
    const parsed = TagsConfigShapeSchema.safeParse(config.config);
    return { categories: parsed.success ? parsed.data.categories : {}, isDefault: false };
  } catch (error) {
    throw internal(error, '[DESK-TAGS-CONFIG] Failed to get config', { error: 'Failed to get tag generation config' });
  }
});

/** POST /channels/:channelId/tags-config: replace the categories. */
export const updateChannelTagsConfig = controller(
  api.channels.tagsConfig.update,
  { checks: { tags: deskTagsAccess({ manage: true }) } },
  async ({ params, body, access }) => {
    const caller = access.tags;
    try {
      const configKey = deskEmailConfigKey(params.channelId);
      await tagService.upsertConfig(configKey, DESK_EMAIL_SOURCE_TYPE, caller.workspaceId, body, caller.userId);
      // Evict the worker-side Redis cache so the pipeline picks up the new config on the very next
      // job rather than waiting for the TTL to expire.
      await invalidateTagConfigCache(configKey);
      return { categories: body.categories };
    } catch (error) {
      throw internal(error, '[DESK-TAGS-CONFIG] Failed to update config', { error: 'Failed to update tag generation config' });
    }
  },
);
const invalidRequest = (issues: z.core.$ZodIssue[]) => new ContractError(400, { error: issues[0]?.message ?? 'Invalid request' });

/** POST /channels/:channelId/tags-config/preview: the desk's LLM categories run on a sample email; nothing is stored. */
export const previewChannelTagGeneration = controller(
  api.channels.tagsConfig.preview,
  { checks: { tags: deskTagsAccess({ manage: false }) }, invalidRequest },
  async ({ params, body, access }) => {
    try {
      const configRow = await tagService.getConfig(deskEmailConfigKey(params.channelId));
      const parsed = configRow ? TagsConfigShapeSchema.safeParse(configRow.config) : null;
      const allCategories = parsed?.success ? parsed.data.categories : DEFAULT_DESK_EMAIL_CONFIG.categories;
      // Manual categories are skip-listed in the pipeline, so only LLM ones produce output.
      const llmCategories = Object.fromEntries(Object.entries(allCategories).filter(([, cfg]) => cfg.method === 'llm'));
      if (Object.keys(llmCategories).length === 0) return { tags: [] };

      const tags = await generateLlmTags(`Subject: ${body.subject}\n\n${body.body}`, llmCategories, access.tags.workspaceId);
      return { tags: tags.map(({ category, tag, reason }) => ({ category, tag, reason: reason ?? null })) };
    } catch (error) {
      throw internal(error, '[DESK-TAGS-CONFIG] previewTagGeneration failed', { error: 'Tag generation preview failed' });
    }
  },
);

/** GET /channels/:channelId/tags-config/generated-tag-categories */
export const channelGeneratedTagCategories = controller(
  api.channels.tagsConfig.generatedTagCategories,
  { checks: { tags: deskTagsAccess({ manage: false }) } },
  async ({ params }) => {
    try {
      const rows = await tagRepository.findDistinctTagCategoriesByConfigKey(deskEmailConfigKey(params.channelId));
      return { categories: rows.map((r) => r.tagCategory) };
    } catch (error) {
      throw internal(error, '[DESK-TAGS-CONFIG] getGeneratedTagCategories failed', { error: 'Failed to load tag categories' });
    }
  },
);

/** GET /channels/:channelId/tags-config/generated-tags/:tagCategory */
export const channelGeneratedTags = controller(
  api.channels.tagsConfig.generatedTags,
  { checks: { tags: deskTagsAccess({ manage: false }) } },
  async ({ params }) => {
    try {
      const rows = await tagRepository.findDistinctTagsByConfigKeyAndCategory(deskEmailConfigKey(params.channelId), params.tagCategory);
      return { tags: rows.map((r) => r.tag) };
    } catch (error) {
      throw internal(error, '[DESK-TAGS-CONFIG] getGeneratedTagsByCategory failed', { error: 'Failed to load tags for category' });
    }
  },
);

/** GET /channels/:channelId/tags-config/conversations-by-tags?tags[]=priority:high (any email in the thread, any tag). */
export const channelConversationsByTags = controller(
  api.channels.tagsConfig.conversationsByTags,
  { checks: { tags: deskTagsAccess({ manage: false }) } },
  async ({ params, query }) => {
    const generatedTags = [query.tags ?? []].flat().filter((t) => t.includes(':'));
    if (generatedTags.length === 0) {
      throw new ContractError(400, { error: 'At least one tag in "category:value" format is required' });
    }
    try {
      return { conversationIds: await tagRepository.findConversationIdsByEmailTags(params.channelId, generatedTags) };
    } catch (error) {
      throw internal(error, '[DESK-TAGS-CONFIG] filterConversationsByTags failed', { error: 'Failed to filter conversations by tags' });
    }
  },
);

/**
 * Server-side ceiling on the generated-tags window. The Topics Explorer caps at 7 calendar days
 * client-side; a 7-day inclusive range runs one millisecond under this.
 */
const MAX_TAG_RANGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Epoch-ms query value as a Date, or null. Blank is null: Number('') is 0, which would scan all history. */
const epochMsToDate = (raw: string | undefined): Date | null => {
  const trimmed = raw?.trim() ?? '';
  const ms = trimmed ? Number(trimmed) : NaN;
  const date = new Date(ms);
  return Number.isFinite(ms) && !Number.isNaN(date.getTime()) ? date : null;
};

/**
 * GET /channels/:channelId/tags-config/generated-tags-by-conversation?startMs=…&endMs=…: the Topics
 * Explorer feed. Tags live in `non_zero`, which Zero does not mirror, so this is their only read path.
 */
export const channelGeneratedTagsByConversation = controller(
  api.channels.tagsConfig.generatedTagsByConversation,
  { checks: { tags: deskTagsAccess({ manage: false }) } },
  async ({ params, query, access }) => {
    const { channelId } = params;
    const ownerUserId = (await classificationRepo.findRawPreferenceByChannelId(channelId))?.ownerUserId;
    if (!(await canViewDeskInsights(channelId, access.tags.userId, ownerUserId))) {
      throw new ContractError(403, { error: 'Only the desk owner or a channel admin can view generated tags for this desk' });
    }

    const start = epochMsToDate(query.startMs);
    const end = epochMsToDate(query.endMs);
    if (!start || !end || start > end) {
      throw new ContractError(400, { error: 'startMs and endMs must be epoch-millisecond values, with startMs before endMs' });
    }
    if (end.getTime() - start.getTime() > MAX_TAG_RANGE_MS) {
      throw new ContractError(400, { error: `Date range cannot exceed ${MAX_TAG_RANGE_MS / (24 * 60 * 60 * 1000)} days` });
    }

    try {
      const rows = await tagRepository.findGeneratedTagsByConversation(channelId, deskEmailConfigKey(channelId), start, end);
      const byConversation = new Map<string, { category: string; tag: string }[]>();
      for (const row of rows) {
        const tags = byConversation.get(row.conversationId) ?? [];
        tags.push({ category: row.tagCategory, tag: row.tag });
        byConversation.set(row.conversationId, tags);
      }
      return { conversations: [...byConversation].map(([conversationId, tags]) => ({ conversationId, tags })) };
    } catch (error) {
      throw internal(error, '[DESK-TAGS-CONFIG] getGeneratedTagsByConversation failed', { error: 'Failed to load generated tags by conversation' });
    }
  },
);
