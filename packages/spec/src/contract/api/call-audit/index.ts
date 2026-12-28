import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { CALL_AUDIT_LIMITS, CALL_AUDIT_RUN_LIMITS } from '../../types.js';
import { z } from 'zod';

// Call audit (dashboard login): recorded calls checked against a rule book.
// - Rule books: named lists of rules, shared by the whole workspace. Support admins write them;
//   whoever manages a call desk may list them, to pick one. A rule's content is sealed
//   (CallAuditRule): the controller checks it on facts, item by item (required, length cap).
// - A call desk's recorded calls, and running an audit on them, for the desk's creator, owner and admins.

const dateish = z.union([z.date(), z.string()]);
const ruleBookId = z.object({ ruleBookId: z.string().min(1) });
const deskId = z.object({ channelId: z.string().min(1) });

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

const deskCall = z.object({
  id: z.string(),
  /** Its agent: a user id, or UNMATCHED_AGENT. */
  agentId: z.string(),
  /** The agent as the telephony provider names them. */
  providerAgent: z.string().nullable(),
  customerNumber: z.string().nullable(),
  startedAt: dateish,
  /** HH:MM:SS */
  duration: z.string().nullable(),
});

/** `/call-audit`. Key order is the mount order. */
export const callAudit = route('/call-audit', {
  /** The call desks the caller manages, by name. */
  desks: {
    method: 'GET',
    path: '/desks',
    response: z.object({ desks: z.array(z.object({ id: z.string(), name: z.string() })) }),
  },
  /** Who took calls on the desk in the last CALL_AUDIT_RUN_LIMITS.days: user ids, and UNMATCHED_AGENT. */
  deskAgents: {
    method: 'GET',
    path: '/desks/:channelId/agents',
    params: deskId,
    response: z.object({ agentIds: z.array(z.string()) }),
  },
  /**
   * The calls a run can take, newest first: answered, with a recording. `last` 10 `calls` is ten
   * per agent, `last` 30 `days` is every call since then.
   */
  deskCalls: {
    method: 'GET',
    path: '/desks/:channelId/calls',
    params: deskId,
    query: z.object({
      /** Comma-separated, as `deskAgents` answers them. */
      agentIds: z.string().min(1),
      last: z.coerce.number().int().min(1).max(CALL_AUDIT_RUN_LIMITS.days),
      unit: z.enum(['calls', 'days']),
    }),
    response: z.object({
      calls: z.array(deskCall),
      /** Calls passed over: missed, or without a recording. */
      skipped: z.number(),
      /** There are more calls than one run takes; these are the newest. */
      hasMore: z.boolean(),
    }),
  },
  /**
   * Runs the workflow that audits this desk, once for all the calls. Answers 202: the results come
   * later, in that run. 409 when no workflow is on for the desk.
   */
  deskAudit: {
    method: 'POST',
    path: '/desks/:channelId/audits',
    params: deskId,
    body: z.object({
      ruleBookId: z.string().min(1),
      callIds: z.array(z.string().min(1)).min(1).max(CALL_AUDIT_RUN_LIMITS.calls),
    }),
    response: z.object({
      /** Calls being audited. */
      started: z.number(),
      /** Calls that can't be audited any more. */
      skipped: z.number(),
      /** The workflow run that audits them. */
      runId: z.string(),
    }),
  },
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
