import { z } from 'zod';
import { FormEntityType } from '@xyne/shared';
import { type UnreadableString, api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { db } from '@/database/client';
import { countFormEntityValuesByValue } from '@/database/repositories/formEntityValueRepository';
import { cacheManager } from '@/utils/cacheManager';
import { logger } from '@/utils/logger';

// ─── Form field values (/form-field-values): moved from routes/formFieldValues.ts ───────────

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Distinct value groups read per aggregate — a backstop for a field used as free text, not the
 * normal path. Groups arrive by count, so the cap only drops the rarest values.
 */
const GROUP_LIMIT = 1000;

/**
 * How long one field's value list is reused. The aggregate scans every row of the field, so it
 * must not run per keystroke; short enough that a newly typed value shows up on the next open.
 */
const CACHE_TTL_SECONDS = 30;

const ListFieldValuesQuerySchema = z.object({
  fieldId: z.string().trim().min(1).max(200),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

type ValueCount = { value: string; count: number };

/** One listed value: plain, or a STRING field's text (sealed), keyed by its hash. */
type ListedValue = { value: string } | { text: UnreadableString; textHash: string };

/**
 * GET /form-field-values: list the values already stored for one custom form field, so its
 * filter can offer them as a dropdown instead of a blind text box. Ordered by how often each
 * value occurs.
 */
export const listFormFieldValues = controller(api.formFieldValues.list, async (input) => {
  try {
    const workspaceId = input.user?.workspaceId;
    if (!input.user?.id || !workspaceId) {
      throw new ContractError(401, { success: false, error: 'Unauthorized' });
    }

    const parsed = ListFieldValuesQuerySchema.safeParse(input.query);
    if (!parsed.success) {
      throw new ContractError(400, {
        success: false,
        error: 'Validation error',
        details: parsed.error.issues,
      });
    }

    const { fieldId, q, limit } = parsed.data;

    // The whole list is cached per workspace + field, and `q`/`limit` are applied to it below,
    // so a debounced search filters in memory instead of re-running the aggregate per keystroke.
    const cacheKey = `form-field-values:${workspaceId}:${fieldId}`;
    let ranked = cacheManager.get<Array<ListedValue & { count: number }>>(cacheKey);

    if (!ranked) {
      // Grouped in the database so only distinct values cross the wire. Workspace-scoped by the
      // tenant ACL extension (see database/tenant/acl-extension.ts).
      const counts = await countFormEntityValuesByValue(
        db,
        { fieldId, entityType: FormEntityType.TICKET },
        GROUP_LIMIT,
      );

      // Keyed case-insensitively so "MID 1" and "mid 1" are one option. Counts arrive sorted,
      // so the spelling kept is the most common one. Texts are already one group per hash
      // (lower(trim(text))), each with one of its spellings.
      const tallyByKey = new Map<string, ValueCount>();
      const texts: Array<{ text: UnreadableString; textHash: string; count: number }> = [];
      for (const entry of counts) {
        if ('text' in entry) {
          texts.push(entry);
          continue;
        }
        const { value, count } = entry;
        const trimmed = value.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        const tally = tallyByKey.get(key);
        if (tally) {
          tally.count += count;
        } else {
          tallyByKey.set(key, { value: trimmed, count });
        }
      }

      // Ties are ordered by the value (plain) or the hash (a text can't be compared).
      const keyOf = (entry: ListedValue): string => ('text' in entry ? entry.textHash : entry.value);
      ranked = [...tallyByKey.values(), ...texts].sort((left, right) =>
        left.count === right.count ? keyOf(left).localeCompare(keyOf(right)) : right.count - left.count,
      );

      cacheManager.set(cacheKey, ranked, CACHE_TTL_SECONDS);
    }

    // `q` filters the plain values; the client filters the texts once it can read them.
    const search = q?.toLowerCase();
    const matches = search ? ranked.filter(entry => 'text' in entry || entry.value.toLowerCase().includes(search)) : ranked;

    return {
      success: true as const,
      values: matches.slice(0, limit).map(entry => ('text' in entry ? { text: entry.text } : { value: entry.value })),
      // The client shows a "refine your search" hint rather than paginating.
      hasMore: matches.length > limit,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[FormFieldValueRoutes] Failed to list form field values:', error);
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});
