import { api } from '@xyne/shared';
import { Request, Response } from 'express';
import { logger } from '@/utils/logger';
import { ContractError, controller } from '@/framework/api';
import { TagServiceError, tagService } from './service';
import { invalidateTagConfigCache } from './pipeline';
import { enqueueTagVespaRefeed } from './vespaSync';
import type {
  ConfirmTagBody,
  CreateTagBody,
  CreateTagsConfigBody,
  DeleteTagBody,
  SetManualTagsBody,
  UpdateTagBody,
  UpdateTagsConfigBody,
} from './schema';

function requireUserId(req: Request, res: Response): string | null {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
  return userId;
}

function requireWorkspaceId(req: Request, res: Response): string | null {
  const workspaceId = req.user?.workspaceId;
  if (!workspaceId) {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
  return workspaceId;
}

/** The caller's user id (the typed routes), or 401. */
function userIdOf(user: { id?: string } | undefined): string {
  if (!user?.id) throw new ContractError(401, { error: 'Unauthorized' });
  return user.id;
}

/** The caller's workspace id (the typed routes), or 401. */
function workspaceIdOf(user: { workspaceId?: string } | undefined): string {
  if (!user?.workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  return user.workspaceId;
}

function mapServiceError(error: unknown): { status: number; message: string } {
  if (error instanceof TagServiceError) {
    return { status: error.status, message: error.message };
  }
  return { status: 500, message: 'Internal server error' };
}

// ─── Tags ──────────────────────────────────────────────────────────────────────

export const listTags = controller(api.tags.list, async (input) => {
  const { sourceId, sourceType, tagCategory } = input.query;

  if (typeof sourceId !== 'string' || typeof sourceType !== 'string') {
    throw new ContractError(400, { error: 'sourceId and sourceType are required query params' });
  }
  if (tagCategory !== undefined && typeof tagCategory !== 'string') {
    throw new ContractError(400, { error: 'tagCategory must be a string' });
  }

  try {
    const tags = await tagService.listTags(sourceId, sourceType, tagCategory);
    return { tags };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] List tags failed:', error);
    throw new ContractError(500, { error: 'Failed to list tags' });
  }
});

/**
 * Bulk-resolve Tag ids to their display values. Used to resolve
 * id-referencing arrays (e.g. Call.labels) back to display text without
 * exposing raw Tag ids in the UI.
 */
export const getTagsByIds = controller(api.tags.byIds, async (input) => {
  const workspaceId = workspaceIdOf(input.user);

  const { ids } = input.query;
  const idList = typeof ids === 'string' ? ids.split(',').map(id => id.trim()).filter(Boolean) : [];
  if (idList.length === 0) {
    return { tags: [] };
  }

  try {
    const tags = await tagService.getTagsByIds(idList, workspaceId);
    return { tags: tags.map(t => ({ id: t.id, tag: t.tag, method: t.method })) };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Get tags by ids failed:', error);
    throw new ContractError(500, { error: 'Failed to resolve tags' });
  }
});

/**
 * Confirm an AI-suggested Tag (flip its method from llm to manual in place).
 * Used by "AI suggestion" tick/cross UIs — accepting keeps the same tag id.
 */
export async function confirmTag(req: Request, res: Response) {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const workspaceId = requireWorkspaceId(req, res);
  if (!workspaceId) return;
  const { tagId } = req.body as ConfirmTagBody;

  try {
    const confirmed = await tagService.confirmTag(tagId, workspaceId, userId);
    void enqueueTagVespaRefeed(confirmed.sourceType, confirmed.sourceId);
    return res.json({ tag: confirmed });
  } catch (error) {
    logger.error('[TAG][CTRL] Confirm tag failed:', error);
    const { status, message } = mapServiceError(error);
    return res.status(status).json({ error: message });
  }
}

export const createTag = controller(api.tags.create, async (input, reply) => {
  const userId = userIdOf(input.user);
  const workspaceId = workspaceIdOf(input.user);
  const { sourceId, sourceType, tagCategory, tag, method, override, configKey } = input.body as CreateTagBody;

  try {
    const created = await tagService.createTag(
      sourceId,
      sourceType,
      workspaceId,
      tagCategory,
      tag,
      method,
      userId,
      override,
      configKey,
    );
    void enqueueTagVespaRefeed(sourceType, sourceId);
    reply.status(201);
    return { tag: created };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Create tag failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

export const updateTag = controller(api.tags.update, async (input) => {
  const userId = userIdOf(input.user);
  const { sourceId, sourceType, tagCategory, oldTag, newTag, override, configKey } = input.body as UpdateTagBody;

  try {
    const updated = await tagService.updateTag(
      sourceId,
      sourceType,
      tagCategory,
      oldTag,
      newTag,
      userId,
      override,
      configKey,
    );
    void enqueueTagVespaRefeed(sourceType, sourceId);
    return { tag: updated };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Update tag failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

export const deleteTag = controller(api.tags.delete, async (input) => {
  const userId = userIdOf(input.user);
  const { sourceId, sourceType, tagCategory, tag, override, configKey } = input.body as DeleteTagBody;

  try {
    await tagService.deleteTag(sourceId, sourceType, tagCategory, tag, userId, override, configKey);
    void enqueueTagVespaRefeed(sourceType, sourceId);
    return { success: true };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Delete tag failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

export const setManualTags = controller(api.tags.setManual, async (input) => {
  const userId = userIdOf(input.user);
  const workspaceId = workspaceIdOf(input.user);

  const { sourceId, sourceType, tagCategory, tags, override, configKey } = input.body as SetManualTagsBody;

  try {
    const updated = await tagService.setManualTags(
      sourceId,
      sourceType,
      workspaceId,
      tagCategory,
      tags,
      userId,
      override,
      configKey,
    );
    void enqueueTagVespaRefeed(sourceType, sourceId);
    return { tags: updated };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Set manual tags failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

// ─── Unique tag values (for Allowed Tags auto-fill) ───────────────────────────

export const getUniqueTagValues = controller(api.tags.uniqueValues, async (input) => {
  const { categoryName, sourceType } = input.query;
  if (typeof categoryName !== 'string' || typeof sourceType !== 'string') {
    throw new ContractError(400, { error: 'categoryName and sourceType are required query params' });
  }
  const workspaceId = workspaceIdOf(input.user);

  try {
    const values = await tagService.getUniqueTagValues(workspaceId, sourceType, categoryName);
    return { values };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Get unique tag values failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

// ─── TagsConfig ──────────────────────────────────────────────────────────────────

export const getCategoriesCatalog = controller(api.tags.configs.categoriesCatalog, async (input) => {
  const { sourceType } = input.query;

  if (typeof sourceType !== 'string') {
    throw new ContractError(400, { error: 'sourceType is a required query param' });
  }

  const workspaceId = workspaceIdOf(input.user);

  try {
    const catalog = await tagService.getCategoriesCatalog(sourceType, workspaceId);
    return { catalog };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Get categories catalog failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

export const getConfig = controller(api.tags.configs.get, async (input) => {
  const { configKey } = input.params;
  const workspaceId = workspaceIdOf(input.user);

  try {
    const config = await tagService.getConfig(configKey);
    if (!config || config.workspaceId !== workspaceId) {
      throw new ContractError(404, { error: `No active config found for configKey "${configKey}"` });
    }
    return { config };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Get config failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

export const listConfigs = controller(api.tags.configs.list, async (input) => {
  const { sourceType } = input.query;

  if (typeof sourceType !== 'string' || sourceType.length === 0) {
    throw new ContractError(400, { error: 'sourceType is required query param' });
  }

  const workspaceId = workspaceIdOf(input.user);

  try {
    const configs = await tagService.listConfigsBySource(sourceType, workspaceId);
    return { configs };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] List configs failed:', error);
    throw new ContractError(500, { error: 'Failed to list configs' });
  }
});

export const createConfig = controller(api.tags.configs.create, async (input, reply) => {
  const userId = userIdOf(input.user);
  const workspaceId = workspaceIdOf(input.user);
  const { configKey, sourceType, config } = input.body as CreateTagsConfigBody;

  try {
    const created = await tagService.createConfig(configKey, sourceType, workspaceId, config, userId);
    await invalidateTagConfigCache(configKey);
    reply.status(201);
    return { config: created };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Create config failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

export const updateConfig = controller(api.tags.configs.update, async (input) => {
  const userId = userIdOf(input.user);
  const workspaceId = workspaceIdOf(input.user);
  const { configKey } = input.params;
  const { config } = input.body as UpdateTagsConfigBody;

  try {
    const existing = await tagService.getConfig(configKey);
    if (!existing || existing.workspaceId !== workspaceId) {
      throw new ContractError(404, { error: `No active config found for configKey "${configKey}"` });
    }
    const updated = await tagService.updateConfig(configKey, config, userId);
    await invalidateTagConfigCache(configKey);
    return { config: updated };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Update config failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});

export const deleteConfig = controller(api.tags.configs.delete, async (input) => {
  const userId = userIdOf(input.user);
  const workspaceId = workspaceIdOf(input.user);
  const { configKey } = input.params;

  try {
    const existing = await tagService.getConfig(configKey);
    if (!existing || existing.workspaceId !== workspaceId) {
      throw new ContractError(404, { error: `No active config found for configKey "${configKey}"` });
    }
    await tagService.deleteConfig(configKey, userId);
    await invalidateTagConfigCache(configKey);
    return { success: true };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TAG][CTRL] Delete config failed:', error);
    const { status, message } = mapServiceError(error);
    throw new ContractError(status, { error: message });
  }
});
