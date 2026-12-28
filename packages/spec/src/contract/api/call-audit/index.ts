import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { CALL_AUDIT_LIMITS } from '../../types.js';
import { z } from 'zod';

// Call audit (dashboard login, Support admins only). So far its rule books: named lists of rules
// that calls will be checked against, shared by the whole workspace. A rule's content is sealed
// (CallAuditRule): the controller checks it on facts, item by item (required, length cap).

const dateish = z.union([z.date(), z.string()]);
const ruleBookId = z.object({ ruleBookId: z.string().min(1) });

const ruleBook = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  updatedAt: dateish,
  /** In the book's order. */
  rules: z.array(z.object({ id: z.string(), name: z.string(), content: unreadableString() })),
});

/** A book as a save sends it: its details and the whole rule list, in order. */
const ruleBookBody = z.object({
  name: z.string().trim().min(1).max(CALL_AUDIT_LIMITS.bookName),
  description: z.string().trim().max(CALL_AUDIT_LIMITS.bookDescription).optional(),
  rules: z
    .array(
      z.object({
        /** The id of a rule already in the book; none for a new one. */
        id: z.string().optional(),
        name: z.string().trim().min(1).max(CALL_AUDIT_LIMITS.ruleName),
        content: unreadableString(),
      }),
    )
    .min(1)
    .max(CALL_AUDIT_LIMITS.rules),
});
/** Filed per rule: `rules[0].content`, `rules[1].content`, ... */
const ruleContentFacts = { 'rules[].content': { textIsEmpty: derive.textIsEmpty, rawLength: derive.rawLength } } as const;

/** `/call-audit`. Key order is the mount order. */
export const callAudit = route('/call-audit', {
  /** Every rule book that is not deleted, by name. */
  ruleBooks: {
    method: 'GET',
    path: '/rule-books',
    response: z.object({
      ruleBooks: z.array(ruleBook.omit({ rules: true }).extend({ ruleCount: z.number() })),
    }),
  },
  /** Answers 201. */
  ruleBookCreate: {
    method: 'POST',
    path: '/rule-books',
    body: ruleBookBody,
    sourceToDerived: ruleContentFacts,
    response: z.object({ ruleBook }),
  },
  ruleBook: {
    method: 'GET',
    path: '/rule-books/:ruleBookId',
    params: ruleBookId,
    response: z.object({ ruleBook }),
  },
  /**
   * Replaces the book's details and its whole rule list. `updatedAt` is the one the caller opened
   * the book with: 409 RULE_BOOK_CHANGED when someone else has saved it since.
   */
  ruleBookUpdate: {
    method: 'PUT',
    path: '/rule-books/:ruleBookId',
    params: ruleBookId,
    body: ruleBookBody.extend({ updatedAt: z.string().datetime() }),
    sourceToDerived: ruleContentFacts,
    response: z.object({ ruleBook }),
  },
  /** Archives the book: it leaves the list, its row and rules stay. */
  ruleBookDelete: {
    method: 'DELETE',
    path: '/rule-books/:ruleBookId',
    params: ruleBookId,
    response: z.object({ success: z.boolean() }),
  },
});
