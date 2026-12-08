import { transaction } from '../base';
import type { PersistedTag } from '@/tags/types';
import { tagRepository } from '@/database/repositories/tagRepository';
import type { TagService } from '@/tags';
import { TAG_METHOD_MAP } from '@/tags/service';
import { Prisma } from '@prisma/client';
export function upsertConfigTx(configKey: string, updatedBy: string | null | undefined, sourceType: string, workspaceId: string, newConfig: { categories: Record<string, { method: "manual" | "llm"; color?: string | undefined; count?: number | undefined; tags?: string[] | undefined; is_new_tag_allowed?: boolean | undefined; blacklist?: string[] | undefined; prompt?: string | undefined; }>; }) {
  return transaction(['Tag', 'TagsConfig'], 'upsertConfig: tag config soft-delete plus replacement insert must commit atomically; tx is not ACL-wrapped', tagRepository.getDb(), async (tx) => {
    const existing = await tagRepository.getActiveConfigByKey(configKey, tx);

    if (existing) {
      await tagRepository.softDeleteConfigRow(existing.id, updatedBy, tx);
    }

    return tagRepository.insertConfigRow({
      configKey,
      sourceType: existing?.sourceType ?? sourceType,
      workspaceId: existing?.workspaceId ?? workspaceId,
      config: newConfig as unknown as Prisma.InputJsonValue,
      createdBy: existing?.createdBy ?? updatedBy,
      updatedBy,
    }, tx);
  });
}
export function replaceTagsForCategoriesTx(categories: Record<string, { method: "manual" | "llm"; color?: string | undefined; count?: number | undefined; tags?: string[] | undefined; is_new_tag_allowed?: boolean | undefined; blacklist?: string[] | undefined; prompt?: string | undefined; }>, self: TagService, sourceId: string, sourceType: string, generatedByCategory: Map<string, { category: string; tag: string; reason?: string | undefined; }[]>, workspaceId: string, configKey: string | null | undefined) {
  return transaction(['Tag', 'TagsConfig'], 'replaceTagsForCategories: generated tag replacement across categories must commit atomically; tx is not ACL-wrapped', tagRepository.getDb(), async (tx) => {
    const result: PersistedTag[] = [];

    for (const [category, categoryConfig] of Object.entries(categories)) {
      if (categoryConfig.method === 'manual') continue;
      self.assertTagNameFormat(category, 'Tag category');

      const method = TAG_METHOD_MAP[categoryConfig.method];
      if (!method) continue;

      const existing = await tagRepository.findActiveTags(sourceId, sourceType, category, tx);
      for (const row of existing) {
        await tagRepository.softDeleteTagRow(row.id, undefined, tx);
      }

      const tagsForCategory = generatedByCategory.get(category) ?? [];
      for (const item of tagsForCategory) {
        const reason = item.reason ?? null;
        await tagRepository.insertTagRow({
          sourceId,
          sourceType,
          workspaceId,
          configKey,
          tagCategory: category,
          tag: item.tag,
          method,
          reason,
        }, tx);
        result.push({ tagCategory: category, tag: item.tag, method, reason });
      }
    }

    return result;
  });
}
