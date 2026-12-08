import { tagService, DEFAULT_DESK_EMAIL_CONFIG } from '@/tags';
import { deskEmailConfigKey, DESK_EMAIL_SOURCE_TYPE } from '@/tags';
import { getGroupedTagsWithConfig } from '@/tags/presentation';
import { logger } from '../utils/logger';
import { api, TAG_FORMAT_REGEX, ChannelRole } from '@xyne/shared';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { EmailClassificationRepository } from '@/database/repositories/emailClassificationRepository';
import { EmailRepository } from '@/database/repositories/emailRepository';
import { syncTicketTagsFromEmail } from '@/tags/deskTicket';
import { ContractError, controller } from '@/framework/api';
import { advisoryXactLock } from '@/bypassAcl/lockServices';
import { TagServiceError } from '@/tags/service';
import { TagMethod } from '@xyne/shared';
import { db } from '@/database/client';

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
      await db.$transaction(async (tx) => {
        await advisoryXactLock(tx, ['Tag'],
          'desk tags: serialize concurrent manual tag adds for the same entity+category',
          `tag-add:${DESK_EMAIL_SOURCE_TYPE}:${emailId}:${category}`);

        const existing = await tx.tag.findFirst({
          where: { sourceId: emailId, sourceType: DESK_EMAIL_SOURCE_TYPE, tagCategory: category, tag, isDeleted: false },
        });
        if (existing) {
          throw new TagServiceError(
            `Active tag "${tag}" already exists for ${DESK_EMAIL_SOURCE_TYPE}/${emailId} in category "${category}"`,
            409,
          );
        }

        if (catConfig.count != null) {
          const current = await tx.tag.count({
            where: { sourceId: emailId, sourceType: DESK_EMAIL_SOURCE_TYPE, tagCategory: category, isDeleted: false },
          });
          if (current >= catConfig.count) {
            throw new TagServiceError(
              `Maximum tag count (${catConfig.count}) reached for category "${category}"`,
              400,
            );
          }
        }

        await tx.tag.create({
          data: {
            sourceId: emailId,
            sourceType: DESK_EMAIL_SOURCE_TYPE,
            workspaceId,
            configKey,
            tagCategory: category,
            tag,
            method: TagMethod.MANUAL,
            createdBy: userId,
            updatedBy: userId,
            createdAt: new Date(),
            updatedAt: new Date(),
            isDeleted: false,
          },
        });
      });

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

