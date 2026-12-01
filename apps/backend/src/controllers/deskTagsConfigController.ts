import { Request, Response } from 'express';
import { tagService, TagsConfigShapeSchema, DEFAULT_DESK_EMAIL_CONFIG } from '@/tags';
import { deskEmailConfigKey, DESK_EMAIL_SOURCE_TYPE } from '@/tags';
import { getGroupedTagsWithConfig } from '@/tags/presentation';
import { logger } from '../utils/logger';
import { api, TAG_FORMAT_REGEX, ChannelRole } from '@xyne/shared';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { canViewDeskInsights } from '@/utils/channelMembership';
import { EmailClassificationRepository } from '@/database/repositories/emailClassificationRepository';
import { EmailRepository } from '@/database/repositories/emailRepository';
import { generateLlmTags } from '@/tags/generators/llm';
import { tagRepository } from '@/database/repositories/tagRepository';
import { syncTicketTagsFromEmail } from '@/tags/deskTicket';
import { addDeskEmailTagTx } from '@/bypassAcl/transactions/deskTagsConfigController';
import { ContractError, controller } from '@/framework/api';

/**
 * Epoch-ms query param as a Date, or null when it is missing or unusable. The
 * blank guard is trimmed: Number('') and Number('  ') are both 0, so `?startMs=`
 * or `?startMs=%20` would otherwise read as epoch 0 and scan all history.
 */
const epochMsToDate = (raw: unknown): Date | null => {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const ms = trimmed ? Number(trimmed) : NaN;
  const date = new Date(ms);
  return Number.isFinite(ms) && !Number.isNaN(date.getTime()) ? date : null;
};

/**
 * Server-side ceiling on the generated-tags window. The Topics Explorer caps at
 * 7 calendar days client-side, but that is not a control: without this a
 * hand-crafted multi-year request reads the channel's whole email table and
 * every tag row hanging off it. A 7-day inclusive range runs 00:00 on day one
 * to 23:59 on day seven, so it measures one millisecond under the cap.
 */
const MAX_TAG_RANGE_MS = 7 * 24 * 60 * 60 * 1000;

export class DeskTagsConfigController {
  private channelParticipantRepo = new ChannelParticipantRepository();
  private channelRepo = new ChannelRepository();
  private classificationRepo = new EmailClassificationRepository();
  private emailRepo = new EmailRepository();

  /**
   * The caller may read (a channel member) or manage (channel admin, channel creator or desk
   * owner) this channel's tags: their user id, else a ContractError (401, 404 or 403).
   */
  private async checkAccess(
    user: { id?: string; workspaceId?: string } | undefined,
    channelId: string,
    requireManageAccess = false,
  ): Promise<string> {
    const userId = user?.id;
    const workspaceId = user?.workspaceId;
    if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthorized' });

    const channel = await this.channelRepo.findById(channelId);
    if (!channel || channel.workspaceId !== workspaceId) throw new ContractError(404, { error: 'Channel not found' });

    // Single query gives membership + role together
    const participant = await this.channelParticipantRepo.findParticipant(channelId, userId);
    if (!participant) throw new ContractError(403, { error: 'Not a member of this channel' });

    if (requireManageAccess) {
      if (participant.role === ChannelRole.ADMIN) return userId;        // channel admin
      if (channel.createdBy === userId) return userId;                  // channel creator
      const preference = await this.classificationRepo.findRawPreferenceByChannelId(channelId);
      if (preference?.ownerUserId === userId) return userId;            // desk owner
      throw new ContractError(403, { error: 'Only the desk owner or a channel admin can manage tag generation config' });
    }

    return userId;
  }

  /** checkAccess for the untyped handlers below: writes the refusal and answers null. */
  private async assertAccess(req: Request, res: Response, channelId: string, requireManageAccess = false): Promise<string | null> {
    try {
      return await this.checkAccess(req.user, channelId, requireManageAccess);
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      res.status(error.status).json(error.body);
      return null;
    }
  }

  /**
   * POST /api/channels/:channelId/tags-config/preview
   * Runs tag generation against the channel's current config on a synthetic email
   * (subject + body provided by the caller). Does not persist any tags.
   * ACL: channel member (read-only operation).
   */
  previewTagGeneration = async (req: Request, res: Response): Promise<void> => {
    const { channelId } = req.params;
    const userId = await this.assertAccess(req, res, channelId);
    if (!userId) return;

    const workspaceId = req.user?.workspaceId;
    if (!workspaceId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const { subject, body } = req.body as { subject?: unknown; body?: unknown };
    if (typeof subject !== 'string' || !subject.trim()) {
      res.status(400).json({ error: 'subject is required' });
      return;
    }
    if (typeof body !== 'string' || !body.trim()) {
      res.status(400).json({ error: 'body is required' });
      return;
    }

    try {
      const configRow = await tagService.getConfig(deskEmailConfigKey(channelId));
      const parsed = configRow ? TagsConfigShapeSchema.safeParse(configRow.config) : null;
      const allCategories =
        parsed?.success ? parsed.data.categories : DEFAULT_DESK_EMAIL_CONFIG.categories;

      // Only LLM categories produce output — manual categories are skip-listed in the pipeline.
      const llmCategories = Object.fromEntries(
        Object.entries(allCategories).filter(([, cfg]) => cfg.method === 'llm'),
      );

      if (Object.keys(llmCategories).length === 0) {
        res.status(200).json({ tags: [] });
        return;
      }

      const context = `Subject: ${subject.trim()}\n\n${body.trim()}`;

      const tags = await generateLlmTags(context, llmCategories, workspaceId);
      res.status(200).json({ tags });
    } catch (error) {
      logger.error('[DESK-TAGS-CONFIG] previewTagGeneration failed', { channelId, error });
      res.status(500).json({ error: 'Tag generation preview failed' });
    }
  };

  /**
   * GET /api/channels/:channelId/tags-config/generated-tag-categories
   * Returns distinct AI tag categories for this channel. Cheap — runs on submenu open.
   * ACL: channel member.
   */
  getGeneratedTagCategories = async (req: Request, res: Response): Promise<void> => {
    const { channelId } = req.params;
    const userId = await this.assertAccess(req, res, channelId);
    if (!userId) return;

    try {
      const rows = await tagRepository.findDistinctTagCategoriesByConfigKey(deskEmailConfigKey(channelId));
      res.status(200).json({ categories: rows.map(r => r.tagCategory) });
    } catch (error) {
      logger.error('[DESK-TAGS-CONFIG] getGeneratedTagCategories failed', { channelId, error });
      res.status(500).json({ error: 'Failed to load tag categories' });
    }
  };

  /**
   * GET /api/channels/:channelId/tags-config/generated-tags/:tagCategory
   * Returns distinct tags for one category. Runs on category click.
   * ACL: channel member.
   */
  getGeneratedTagsByCategory = async (req: Request, res: Response): Promise<void> => {
    const { channelId, tagCategory } = req.params;
    const userId = await this.assertAccess(req, res, channelId);
    if (!userId) return;

    try {
      const rows = await tagRepository.findDistinctTagsByConfigKeyAndCategory(
        deskEmailConfigKey(channelId),
        tagCategory,
      );
      res.status(200).json({ tags: rows.map(r => r.tag) });
    } catch (error) {
      logger.error('[DESK-TAGS-CONFIG] getGeneratedTagsByCategory failed', { channelId, tagCategory, error });
      res.status(500).json({ error: 'Failed to load tags for category' });
    }
  };

  /**
   * GET /api/channels/:channelId/tags-config/conversations-by-tags?tags[]=priority:high
   * Returns conversationIds of tickets where any email in the conversation carries
   * any of the requested category:tag values (OR semantics across all emails in the thread).
   * ACL: channel member.
   */
  filterConversationsByTags = async (req: Request, res: Response): Promise<void> => {
    const { channelId } = req.params;
    const userId = await this.assertAccess(req, res, channelId);
    if (!userId) return;

    const rawTags = req.query['tags'];
    const generatedTags: string[] = Array.isArray(rawTags)
      ? (rawTags as string[]).filter(t => typeof t === 'string' && t.includes(':'))
      : typeof rawTags === 'string' && rawTags.includes(':')
        ? [rawTags]
        : [];

    if (generatedTags.length === 0) {
      res.status(400).json({ error: 'At least one tag in "category:value" format is required' });
      return;
    }

    logger.info('[DESK-TAGS-CONFIG] filterConversationsByTags entered', { channelId, generatedTags });

    try {
      const conversationIds = await tagRepository.findConversationIdsByEmailTags(
        channelId,
        generatedTags,
      );
      logger.info('[DESK-TAGS-CONFIG] filterConversationsByTags success', { channelId, count: conversationIds.length });
      res.status(200).json({ conversationIds });
    } catch (error) {
      logger.error('[DESK-TAGS-CONFIG] filterConversationsByTags failed', { channelId, generatedTags, error });
      res.status(500).json({ error: 'Failed to filter conversations by tags' });
    }
  };

  /**
   * GET /api/channels/:channelId/tags-config/generated-tags-by-conversation?startMs=…&endMs=…
   *
   * Tag values per conversation for this channel in the given date range. Tags
   * live in the `non_zero` schema, which Zero does not mirror, so this is the
   * only read path for grouping tickets by tag category.
   * ACL: desk owner or channel admin (topics explorer feed — desk insights).
   */
  getGeneratedTagsByConversation = async (req: Request, res: Response): Promise<void> => {
    const { channelId } = req.params;
    const userId = await this.assertAccess(req, res, channelId);
    if (!userId) return;

    const ownerUserId = (await this.classificationRepo.findRawPreferenceByChannelId(channelId))?.ownerUserId;
    if (!(await canViewDeskInsights(channelId, userId, ownerUserId))) {
      res.status(403).json({ error: 'Only the desk owner or a channel admin can view generated tags for this desk' });
      return;
    }

    const start = epochMsToDate(req.query['startMs']);
    const end = epochMsToDate(req.query['endMs']);
    if (!start || !end || start > end) {
      res.status(400).json({
        error: 'startMs and endMs must be epoch-millisecond values, with startMs before endMs',
      });
      return;
    }
    if (end.getTime() - start.getTime() > MAX_TAG_RANGE_MS) {
      res.status(400).json({
        error: `Date range cannot exceed ${MAX_TAG_RANGE_MS / (24 * 60 * 60 * 1000)} days`,
      });
      return;
    }

    try {
      const rows = await tagRepository.findGeneratedTagsByConversation(
        channelId,
        deskEmailConfigKey(channelId),
        start,
        end,
      );

      const byConversation = new Map<string, { category: string; tag: string }[]>();
      for (const row of rows) {
        const tags = byConversation.get(row.conversationId) ?? [];
        tags.push({ category: row.tagCategory, tag: row.tag });
        byConversation.set(row.conversationId, tags);
      }

      const conversations = [...byConversation].map(([conversationId, tags]) => ({
        conversationId,
        tags,
      }));

      res.status(200).json({ conversations });
    } catch (error) {
      logger.error('[DESK-TAGS-CONFIG] getGeneratedTagsByConversation failed', { channelId, error });
      res.status(500).json({ error: 'Failed to load generated tags by conversation' });
    }
  };

  // Resolves emailId → channelId; 404 if the email is not found.
  private async channelIdOfEmail(emailId: string): Promise<string> {
    const email = await this.emailRepo.findById(emailId);
    if (!email) throw new ContractError(404, { error: 'Email not found' });
    return email.channelId;
  }

  /**
   * GET /api/tags/entity/desk-email/:emailId
   * Returns grouped tags + config options for a specific email.
   * ACL: user must be a channel member.
   */
  deskEmailTags = controller(api.tags.deskEmail, async (input) => {
    const { emailId } = input.params;

    const channelId = await this.channelIdOfEmail(emailId);

    await this.checkAccess(input.user, channelId);

    try {
      const groups = await getGroupedTagsWithConfig(emailId, DESK_EMAIL_SOURCE_TYPE, deskEmailConfigKey(channelId));
      return { groups };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[DESK-TAGS] Failed to get email tags', { emailId, error });
      throw new ContractError(500, { error: 'Failed to get email tags' });
    }
  });

  /**
   * POST /api/tags/entity/desk-email/:emailId
   * Manually adds a tag to a specific email.
   * ACL: user must be desk owner, channel creator, or channel admin.
   */
  addDeskEmailTag = controller(api.tags.deskEmailAdd, async (input, reply) => {
    const { emailId } = input.params;
    const { category, tag } = input.body ?? {};

    if (typeof category !== 'string' || typeof tag !== 'string') {
      throw new ContractError(400, { error: 'category and tag are required' });
    }
    if (!TAG_FORMAT_REGEX.test(category)) {
      throw new ContractError(400, { error: `Tag category "${category}" does not match required format (lowercase, hyphen-separated, alphanumeric)` });
    }
    if (!TAG_FORMAT_REGEX.test(tag)) {
      throw new ContractError(400, { error: `Tag "${tag}" does not match required format (lowercase, hyphen-separated, alphanumeric)` });
    }

    const channelId = await this.channelIdOfEmail(emailId);

    const userId = await this.checkAccess(input.user, channelId, true);

    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' }); // checkAccess already guaranteed this; satisfies TS
    const configKey = deskEmailConfigKey(channelId);

    try {
      const configRow = await tagService.getConfig(configKey);
      const configCategories = configRow
        ? ((configRow.config as any)?.categories ?? {})
        : DEFAULT_DESK_EMAIL_CONFIG.categories;
      const catConfig = configCategories[category];
      if (!catConfig) {
        throw new ContractError(400, { error: `Tag category "${category}" is not configured` });
      }

      const allowedTags: string[] = catConfig.tags ?? [];
      if (!catConfig.is_new_tag_allowed && !allowedTags.includes(tag)) {
        throw new ContractError(400, { error: `Tag "${tag}" is not in the allowed list for category "${category}"` });
      }

      // Advisory lock scoped to (sourceType, sourceId, category) serializes concurrent
      // manual tag adds for the same entity+category without requiring serializable isolation.
      await addDeskEmailTagTx(emailId, category, tag, catConfig, workspaceId, configKey, userId);

      // Sync ticket tags outside the transaction — raw tx bypasses tagService hooks.
      void syncTicketTagsFromEmail(emailId);

      reply.status(201);
      return { success: true };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      if (error?.status === 409) {
        logger.debug('[DESK-TAGS] addDeskEmailTag: tag already exists (idempotent)', { emailId, category, tag });
        return { success: true, existed: true };
      }
      logger.error('[DESK-TAGS] Failed to add email tag', { emailId, category, tag, error });
      throw new ContractError(error?.status ?? 500, { error: error?.message ?? 'Failed to add tag' });
    }
  });

  /**
   * DELETE /api/tags/entity/desk-email/:emailId
   * Removes a manually-added tag from a specific email.
   * ACL: user must be desk owner, channel creator, or channel admin.
   */
  removeDeskEmailTag = controller(api.tags.deskEmailRemove, async (input) => {
    const { emailId } = input.params;
    const { category, tag } = input.body ?? {};

    if (typeof category !== 'string' || typeof tag !== 'string') {
      throw new ContractError(400, { error: 'category and tag are required' });
    }

    const channelId = await this.channelIdOfEmail(emailId);

    const userId = await this.checkAccess(input.user, channelId, true);

    const configKey = deskEmailConfigKey(channelId);

    try {
      await tagService.deleteTag(emailId, DESK_EMAIL_SOURCE_TYPE, category, tag, userId, true, configKey);
      return { success: true };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      if (error?.status === 404) {
        throw new ContractError(404, { error: error.message });
      }
      logger.error('[DESK-TAGS] Failed to remove email tag', { emailId, category, tag, error });
      throw new ContractError(500, { error: 'Failed to remove tag' });
    }
  });
}

