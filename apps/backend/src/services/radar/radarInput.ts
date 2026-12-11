// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * Input parsing for the Radar SDK routes (api/sdk/direct.ts): the Pending Others page query and
//  * a reader's rule conditions. Moved here from the old, unmounted Express router.
//  */
// import type { Request } from 'express';
// import { MAX_RULE_VALUES, MAX_RULE_VALUE_LENGTH } from '@xyne/shared';
// import type { PendingOthersPageQuery } from '@/services/radar/radarFeedService';
//
// const MAX_PAGE_SIZE = 50;
// const DEFAULT_PAGE_SIZE = 5;
//
// const intParam = (value: unknown, fallback: number): number => {
//   const n = typeof value === 'string' ? Number.parseInt(value, 10) : Number.NaN;
//   return Number.isFinite(n) && n >= 0 ? n : fallback;
// };
// const listParam = (value: unknown): string[] =>
//   typeof value === 'string'
//     ? value
//         .split(',')
//         .map((v) => v.trim())
//         .filter(Boolean)
//     : [];
// const dateParam = (value: unknown): Date | null => {
//   if (typeof value !== 'string' || !value) return null;
//   const d = new Date(value);
//   return Number.isNaN(d.getTime()) ? null : d;
// };
//
// /** Query string -> a Pending Others page request. Anything malformed falls back
//  *  to "no narrowing" rather than failing the feed. */
// export const parsePageQuery = (query: Request['query']): PendingOthersPageQuery => ({
//   page: intParam(query.page, 0),
//   mutedPage: intParam(query.mutedPage, 0),
//   pageSize: Math.min(MAX_PAGE_SIZE, Math.max(1, intParam(query.pageSize, DEFAULT_PAGE_SIZE))),
//   holderIds: listParam(query.holders),
//   channelIds: listParam(query.channels),
//   createdFrom: dateParam(query.createdFrom),
//   createdTo: dateParam(query.createdTo),
// });
//
// const RULE_SCOPES = new Set(['channel', 'keyword', 'mention', 'sender']);
//
// interface CleanCondition {
//   scope: string;
//   values: string[];
// }
//
// /** Either the rebuilt conditions or the reason there are none, so the caller
//  *  can say which refusal this was rather than always "needs a condition". */
// type CleanResult = { conditions: CleanCondition[] } | { error: string };
//
// /** Client input is untrusted and this JSON decides what a reader sees, so the
//  *  shape is rebuilt rather than checked and passed along. */
// export function cleanConditions(raw: unknown): CleanResult {
//   if (!Array.isArray(raw)) return { error: 'A rule needs at least one condition' };
//   const byScope = new Map<string, string[]>();
//   // Both bounds are refusals, never trims. A rule stored with one of its values
//   // quietly missing matches something other than what was asked for, and the
//   // caller is told neither that it happened nor which part went.
//   let tooLong = false;
//   let tooMany = false;
//   for (const entry of raw) {
//     if (typeof entry !== 'object' || entry === null) continue;
//     const c = entry as { scope?: unknown; values?: unknown };
//     if (typeof c.scope !== 'string' || !RULE_SCOPES.has(c.scope)) continue;
//     if (!Array.isArray(c.values)) continue;
//     const trimmed = c.values
//       .filter((v): v is string => typeof v === 'string')
//       .map((v) => v.trim())
//       .filter((v) => v !== '');
//     if (trimmed.some((v) => v.length > MAX_RULE_VALUE_LENGTH)) tooLong = true;
//     // Counted after de-duplication: a repeated value is the caller being
//     // redundant, not the caller exceeding a limit.
//     const values = [...new Set(trimmed.filter((v) => v.length <= MAX_RULE_VALUE_LENGTH))];
//     if (values.length > MAX_RULE_VALUES) tooMany = true;
//     if (values.length === 0) continue;
//     // One condition per scope, so the stored shape can only ever mean what the
//     // evaluator reads it as.
//     const existing = byScope.get(c.scope);
//     if (existing) {
//       for (const v of values) if (!existing.includes(v)) existing.push(v);
//       // Two entries for one scope can cross the cap even when neither did.
//       if (existing.length > MAX_RULE_VALUES) tooMany = true;
//     } else {
//       byScope.set(c.scope, values);
//     }
//   }
//   if (tooLong) {
//     return { error: `A rule value cannot be longer than ${MAX_RULE_VALUE_LENGTH} characters` };
//   }
//   if (tooMany) {
//     return { error: `A condition holds at most ${MAX_RULE_VALUES} values` };
//   }
//   const conditions = [...byScope.entries()].map(([scope, values]) => ({ scope, values }));
//   if (conditions.length > 0) return { conditions };
//   return { error: 'A rule needs at least one condition' };
// }
