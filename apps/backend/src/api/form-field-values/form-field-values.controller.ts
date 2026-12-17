import { z } from 'zod';
import { FormEntityType } from '@xyne/shared';
import { api, UnreadableString } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { db } from '@/database/client';
import { countFormEntityValuesByValue } from '@/database/repositories/formEntityValueRepository';
import { cacheManager } from '@/utils/cacheManager';
import { logger } from '@/utils/logger';

// ─── Form field values (/form-field-values): moved from routes/formFieldValues.ts ───────────

const DEFAULT_LIMIT = 50;

/**
 * Distinct value groups read per aggregate — a backstop for a field used as free text, not the
 * normal path. Groups arrive by count, so the cap only drops the rarest values.
 */
const GROUP_LIMIT = 1000;

/** A text field's whole list: its values are sealed, so the dashboard searches them itself. */
const MAX_LIMIT = GROUP_LIMIT;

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

type StoredValue = string | UnreadableString;
type ValueCount = { value: StoredValue; count: number };

const sortText = (value: StoredValue): string => (value instanceof UnreadableString ? '' : value);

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
    let ranked = cacheManager.get<StoredValue[]>(cacheKey);

    if (!ranked) {
      // Grouped in the database so only distinct values cross the wire. Workspace-scoped by the
      // tenant ACL extension (see database/tenant/acl-extension.ts).
      const counts = await countFormEntityValuesByValue(
        db,
        { fieldId, entityType: FormEntityType.TICKET },
        GROUP_LIMIT,
      );

      // Keyed case-insensitively so "MID 1" and "mid 1" are one option. Counts arrive sorted,
      // so the spelling kept is the most common one. Sealed text is already one row per hash.
      const tallyByKey = new Map<StoredValue, ValueCount>();
      for (const { value, count } of counts) {
        if (value instanceof UnreadableString) {
          tallyByKey.set(value, { value, count });
          continue;
        }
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

      ranked = [...tallyByKey.values()]
        .sort((left, right) =>
          left.count === right.count
            ? sortText(left.value).localeCompare(sortText(right.value))
            : right.count - left.count,
        )
        .map(tally => tally.value);

      cacheManager.set(cacheKey, ranked, CACHE_TTL_SECONDS);
    }

    const search = q?.toLowerCase();
    // Sealed text can't be searched here, so it all stays in.
    const matches = search
      ? ranked.filter(value => value instanceof UnreadableString || value.toLowerCase().includes(search))
      : ranked;

    return {
      success: true as const,
      values: matches
        .slice(0, limit)
        .map(value => (value instanceof UnreadableString ? value : UnreadableString.make(value))),
      // The client shows a "refine your search" hint rather than paginating.
      hasMore: matches.length > limit,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[FormFieldValueRoutes] Failed to list form field values:', error);
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});
