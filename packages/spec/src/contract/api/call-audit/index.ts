import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { CALL_AUDIT_LIMITS, CALL_AUDIT_RUN_LIMITS } from '../../types.js';
import { z } from 'zod';

// Call audit (dashboard login): recorded calls checked against a rule book.
// - Rule books: named lists of rules, shared by the whole workspace. Support admins write them;
//   whoever manages a call desk may list them, to pick one. A rule's content is sealed
//   (CallAuditRule): the controller checks it on facts, item by item (required, length cap).
// - A call desk's recorded calls, the recordings uploaded for it, running an audit on either, and the
//   desk's audits with their results, for the desk's creator, owner and admins. A rule's text and the
//   quotes of a call are sealed.

/**
 * A schema under a name of its own (`interface CallSchema extends Named<typeof call> {}`). The type of
 * the whole API then refers to it by that name wherever it is nested, instead of spelling it out each
 * time: the compiler refuses a type whose text passes a million characters (TS7056).
 */
type Named<T> = T;

const dateish = z.union([z.date(), z.string()]);
const ruleBookId = z.object({ ruleBookId: z.string().min(1) });
const deskId = z.object({ channelId: z.string().min(1) });
const auditId = z.object({ runId: z.string().min(1) });
const recordingId = z.object({ recordingId: z.string().min(1) });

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

const deskCallShape = z.object({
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
export interface DeskCallSchema extends Named<typeof deskCallShape> {}
const deskCall: DeskCallSchema = deskCallShape;

/** A recording uploaded for a desk, to be audited like the desk's own calls. */
const uploadedRecordingShape = z.object({
  id: z.string(),
  fileName: z.string(),
  /** What the file is, by its name: what a player is told. */
  contentType: z.string(),
  sizeBytes: z.number(),
  /** A user id. */
  uploadedBy: z.string(),
  createdAt: dateish,
});
export interface UploadedRecordingSchema extends Named<typeof uploadedRecordingShape> {}
const uploadedRecording: UploadedRecordingSchema = uploadedRecordingShape;

/** As the desk's list has it. */
const listedRecordingShape = uploadedRecordingShape.extend({
  /** The audits that took it, without those that could not check it. */
  auditCount: z.number(),
});
export interface ListedRecordingSchema extends Named<typeof listedRecordingShape> {}
const listedRecording: ListedRecordingSchema = listedRecordingShape;

/** As a call of an audit. `deleted`: its file was removed, so it can't be played. */
const auditedRecordingShape = uploadedRecordingShape.extend({ deleted: z.boolean() });
export interface AuditedRecordingSchema extends Named<typeof auditedRecordingShape> {}
const auditedRecording: AuditedRecordingSchema = auditedRecordingShape;

/** An audit: one press of "Run audit", and how far it is. */
const auditShape = z.object({
  /** The workflow run that checks its calls. */
  id: z.string(),
  deskId: z.string(),
  /** Of the rule book it checks against; more than one when the workflow uses several. */
  ruleBookNames: z.array(z.string()),
  /** A user id. */
  requestedBy: z.string(),
  createdAt: dateish,
  /** `failed`: its workflow run ended before it checked a call. */
  status: z.enum(['running', 'done', 'failed']),
  callCount: z.number(),
  /** Of its calls: those checked, those that could not be, and those that broke a rule. */
  checkedCount: z.number(),
  failedCount: z.number(),
  brokenCount: z.number(),
});
export interface AuditSchema extends Named<typeof auditShape> {}
const audit: AuditSchema = auditShape;

/** One call of an audit: a desk call, or an uploaded recording. */
const auditedCall = z.object({
  id: z.string(),
  status: z.enum(['pending', 'running', 'done', 'failed']),
  /** Why it could not be checked, in words for the user. */
  error: z.string().nullable(),
  /** The desk call. Null for an uploaded recording, and when the call is not on the audit's desk any more. */
  call: deskCall.nullable(),
  /** The uploaded recording, when it is one. */
  recording: auditedRecording.nullable(),
});

/** A rule as a call was checked against it, and what was found. */
const checkedRule = z.object({
  id: z.string(),
  name: z.string(),
  content: unreadableString(),
  /** `unchecked`: the audit gave no answer for it. */
  result: z.enum(['broken', 'not_broken', 'unchecked']),
  /** That it was broken, 0 to 1; null when it was not. */
  probability: z.number().nullable(),
  /** Where it was broken, in call order and in seconds from the start. */
  moments: z.array(
    z.object({
      startSeconds: z.number(),
      endSeconds: z.number(),
      /** Null for a silence, or when it isn't known who speaks. */
      speaker: z.enum(['agent', 'customer']).nullable(),
      /** What was said; null when it was only heard in the audio. */
      quote: unreadableString().nullable(),
    }),
  ),
});

/** A call in the list of its audit. */
const auditedCallSummaryShape = auditedCall.extend({
  /** Names of the rules it broke. */
  brokenRules: z.array(z.string()),
  /** Rules the audit gave no answer for. */
  uncheckedCount: z.number(),
});
export interface AuditedCallSummarySchema extends Named<typeof auditedCallSummaryShape> {}
const auditedCallSummary: AuditedCallSummarySchema = auditedCallSummaryShape;

/** A call with every rule it was checked against, in the book's order. */
const auditedCallDetailsShape = auditedCall.extend({
  /** Where the phone provider keeps a desk call's recording. An uploaded one is read from `recordingFile`. */
  recordingUrl: z.string().nullable(),
  rules: z.array(checkedRule),
});
export interface AuditedCallDetailsSchema extends Named<typeof auditedCallDetailsShape> {}
const auditedCallDetails: AuditedCallDetailsSchema = auditedCallDetailsShape;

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
   * The recordings uploaded for the desk that still have their file, newest first. `cursor` is the
   * `nextCursor` of the page before.
   */
  deskRecordings: {
    method: 'GET',
    path: '/desks/:channelId/recordings',
    params: deskId,
    query: z.object({ cursor: z.string().optional() }),
    response: z.object({
      recordings: z.array(listedRecording),
      nextCursor: z.string().nullable(),
      /** What can be uploaded: the extensions a file's name may have, and its largest size. */
      accepts: z.object({ extensions: z.array(z.string()), maxBytes: z.number() }),
    }),
  },
  /**
   * Uploads one recording for the desk: multipart, the file in the field `file`. Answers 201. 400 when
   * the file is not a recording, 413 when it is too large.
   */
  recordingUpload: {
    method: 'POST',
    path: '/desks/:channelId/recordings',
    params: deskId,
    response: z.object({ recording: uploadedRecording }),
  },
  /**
   * Runs the workflow that audits this desk, once for everything picked: desk calls, recordings
   * uploaded for the desk, or both, 1 to CALL_AUDIT_RUN_LIMITS.calls together. Answers 202: the results
   * come later, in that run. 409 when no workflow is on for the desk.
   */
  deskAudit: {
    method: 'POST',
    path: '/desks/:channelId/audits',
    params: deskId,
    body: z
      .object({
        ruleBookId: z.string().min(1),
        callIds: z.array(z.string().min(1)).max(CALL_AUDIT_RUN_LIMITS.calls).default([]),
        recordingIds: z.array(z.string().min(1)).max(CALL_AUDIT_RUN_LIMITS.calls).default([]),
      })
      .refine(({ callIds, recordingIds }) => {
        const picked = callIds.length + recordingIds.length;
        return picked >= 1 && picked <= CALL_AUDIT_RUN_LIMITS.calls;
      }, `Pick 1 to ${CALL_AUDIT_RUN_LIMITS.calls} calls`),
    response: z.object({
      /** Calls and recordings being audited. */
      started: z.number(),
      /** Those that can't be audited any more. */
      skipped: z.number(),
      /** The workflow run that audits them: the id of the audit. */
      runId: z.string(),
    }),
  },
  /** The desk's audits, newest first. `cursor` is the `nextCursor` of the page before. */
  deskAudits: {
    method: 'GET',
    path: '/desks/:channelId/audits',
    params: deskId,
    query: z.object({ cursor: z.string().optional() }),
    response: z.object({ audits: z.array(audit), nextCursor: z.string().nullable() }),
  },
  /** An audit and its calls, in the order they were picked. */
  audit: {
    method: 'GET',
    path: '/audits/:runId',
    params: auditId,
    response: z.object({ audit, calls: z.array(auditedCallSummary) }),
  },
  /** One call of an audit, with every rule in the book's order. */
  auditCall: {
    method: 'GET',
    path: '/audits/:runId/calls/:callAuditId',
    params: auditId.extend({ callAuditId: z.string().min(1) }),
    response: z.object({ call: auditedCallDetails }),
  },
  /** Removes an uploaded recording's file and takes it off its desk's list. The results of its audits stay. */
  recordingDelete: {
    method: 'DELETE',
    path: '/recordings/:recordingId',
    params: recordingId,
    response: z.object({ success: z.boolean() }),
  },
  /** An uploaded recording's file, to play. 404 once it is deleted. */
  recordingFile: {
    method: 'GET',
    path: '/recordings/:recordingId/file',
    params: recordingId,
    response: z.never(),
    file: true,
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
