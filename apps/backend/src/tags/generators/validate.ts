import { TAG_FORMAT_REGEX } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import type { CategoryConfig } from '../types.js';

/** The tags a category config allows, deduplicated and capped per category. Anything else an entry carries is kept. */
export function validateGeneratedTags<T extends { category: string; tag: string; reason?: string | UnreadableString }>(
  raw: T[],
  categories: Record<string, CategoryConfig>,
): T[] {
  const seen = new Set<string>();
  const byCategory = new Map<string, T[]>();

  for (const entry of raw) {
    const category = entry.category.trim().toLowerCase();
    const tag = entry.tag.trim().toLowerCase();

    if (!TAG_FORMAT_REGEX.test(category) || !TAG_FORMAT_REGEX.test(tag)) {
      continue;
    }

    const categoryConfig = categories[category];
    if (!categoryConfig) {
      continue;
    }

    if (categoryConfig.blacklist?.includes(tag)) {
      continue;
    }

    if (!categoryConfig.is_new_tag_allowed && !(categoryConfig.tags ?? []).includes(tag)) {
      continue;
    }

    const key = `${category}::${tag}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    const reason =
      entry.reason instanceof UnreadableString || (typeof entry.reason === 'string' && entry.reason.length > 0)
        ? entry.reason
        : undefined;
    const group = byCategory.get(category) ?? [];
    group.push({ ...entry, category, tag, reason });
    byCategory.set(category, group);
  }

  const result: T[] = [];
  for (const [category, tagsForCategory] of byCategory) {
    const maxTags = categories[category]?.count;
    result.push(...(maxTags !== undefined ? tagsForCategory.slice(0, maxTags) : tagsForCategory));
  }

  return result;
}
