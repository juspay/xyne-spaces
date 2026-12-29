import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { derive } from '../../../../core/extractors.js';
import { z } from 'zod';
import { claw } from '../claw/index.js';

// ── The dashboard's ticket actions (/tickets/..., dashboard login) ──
// Boards, tags, Flow groups, duplicates, AI suggestions, attachments and merges. Where Claw has a
// twin (/tickets/claw/...), the same params, bodies and answers. Tag names, board names and
// form-field values are plaintext by policy (tickets.title and tickets.description are sealed); the
// duplicate check's candidates are search hits, whose text fields can hold a sealed column.

const ticketId = z.object({ ticketId: z.string().min(1) });

/**
 * A string checked as Joi's `string().trim()` checked it (validate() in middleware/validation.ts),
 * without trimming it: the handler got the body as sent. `messages` are the Joi schema's own.
 */
function joiTrimmedString(messages: { base: string; required: string; empty?: string; min?: [number, string]; max?: [number, string] }) {
  let schema = z.string({ error: (issue) => (issue.input === undefined ? messages.required : messages.base) });
  const { empty, min, max } = messages;
  if (empty) schema = schema.refine((value) => value.trim().length > 0, empty);
  if (min) schema = schema.refine((value) => value.trim().length >= min[0], min[1]);
  if (max) schema = schema.refine((value) => value.trim().length <= max[0], max[1]);
  return schema;
}

/**
 * The new ticket the duplicate check compares (ticketDuplicateCheckSchema, was validators/ticketDuplicateValidator.ts).
 * `title` and `description` are UnreadableStrings: the handler checks their lengths on facts.
 */
export const ticketDuplicateCheckBody = z.strictObject({
  title: unreadableString(joiTrimmedString({ base: 'Title must be a string', required: 'Title is required' })),
  description: unreadableString(joiTrimmedString({ base: 'Description must be a string', required: 'Description must be a string' })).optional(),
  projectId: joiTrimmedString({ base: 'Project ID must be a string', required: 'Project ID is required', empty: 'Project ID is required' }),
  limit: z
    .number({ error: 'Limit must be a number' })
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(10, 'Limit cannot exceed 10')
    .optional(),
});

/**
 * The new ticket a board is suggested for (ticketBoardSuggestionSchema, was validators/ticketBoardValidator.ts).
 * `title` and `description` are UnreadableStrings: the handler checks their lengths on facts.
 */
export const ticketBoardSuggestionBody = z.strictObject({
  title: unreadableString(joiTrimmedString({ base: 'Title must be a string', required: 'Title is required' })),
  description: unreadableString(joiTrimmedString({ base: 'Description must be a string', required: 'Description must be a string' })).optional(),
  projectId: joiTrimmedString({ base: 'Project ID must be a string', required: 'Project ID is required', empty: 'Project ID is required' }),
});

/**
 * Joi's default messages, after the field's label (`"boards[0].id" is required`): the backend
 * puts the label in front (ticketFieldSuggestionsSchema had no messages of its own).
 */
const joiDefault = { error: (issue: { input?: unknown }) => (issue.input === undefined ? 'is required' : 'must be a string') };

/**
 * The new ticket the fields are suggested for (ticketFieldSuggestionsSchema, was validators/ticketBoardValidator.ts).
 * `title` and `description` are UnreadableStrings, only put into the prompt.
 */
export const ticketFieldSuggestionsBody = z.strictObject({
  title: unreadableString(z.string(joiDefault)),
  description: unreadableString(z.string(joiDefault)).optional(),
  boards: z.array(
    z.strictObject(
      {
        id: z.string(joiDefault).min(1, 'is not allowed to be empty'),
        name: z.string(joiDefault),
        description: z.string(joiDefault).optional(),
      },
      { error: (issue) => (issue.input === undefined ? 'is required' : 'must be of type object') },
    ),
    { error: (issue) => (issue.input === undefined ? 'is required' : 'must be an array') },
  ),
});

/** A search hit's text: plain (a ticket title) or a sealed column as the search read it. */
const hitText = unreadableString();

const duplicateAnalysis = z.object({
  isDuplicate: z.boolean(),
  duplicateTicketId: z.string().nullable().optional(),
  confidence: z.number().optional(),
  reason: z.string().optional(),
  error: z.string().optional(),
  matches: z
    .array(
      z.object({
        id: z.string(),
        tier: z.enum(['likely', 'similar']),
        score: z.number(),
        relation: z.enum(['duplicate', 'regression', 'related', 'unrelated']).optional(),
      }),
    )
    .optional(),
});

const boardCandidate = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  boardType: z.string().optional(),
  stageCount: z.number().optional(),
});

/** `/tickets/...`. Key order is the mount order: the literal paths before `/:ticketId/...`. */
export const actions = route('', {
  /** Boards holding tickets the caller created or is assigned (support tickets excluded). */
  myBoardIds: {
    method: 'GET',
    path: '/my-board-ids',
    response: claw.myBoardIds.response,
  },
  /** A board's ticket form fields. */
  boardFields: {
    method: 'GET',
    path: '/board-fields',
    query: claw.boardFields.query,
    response: claw.boardFields.response,
  },
  /** Add and/or remove tags across up to 1000 tickets of the caller's workspace. */
  bulkTags: {
    method: 'POST',
    path: '/bulk-tags',
    body: claw.bulkTags.body,
    response: claw.bulkTags.response,
  },
  /** Tickets of the project that look like the one being written, and the verdict on them. */
  duplicates: {
    method: 'POST',
    path: '/duplicates',
    body: ticketDuplicateCheckBody,
    sourceToDerived: {
      title: { textIsEmpty: derive.textIsEmpty, textLength: derive.textLength },
      description: { textLength: derive.textLength },
    },
    response: z.object({
      success: z.literal(true),
      data: z.object({
        candidates: z.array(
          z.object({
            id: z.string(),
            xyneId: z.string().optional(),
            title: hitText,
            description: hitText,
            boardId: z.string().optional(),
            status: z.string().optional(),
            stage: hitText.optional(),
            relevanceScore: z.number().optional(),
            channelId: z.string().optional(),
            conversationId: z.string().optional(),
            createdAt: z.string().optional(),
          }),
        ),
        analysis: duplicateAnalysis,
      }),
    }),
  },
  /** The project's board the new ticket most likely belongs on. */
  suggestBoard: {
    method: 'POST',
    path: '/suggest-board',
    body: ticketBoardSuggestionBody,
    sourceToDerived: {
      title: { textIsEmpty: derive.textIsEmpty, textLength: derive.textLength },
      description: { textLength: derive.textLength },
    },
    response: z.object({
      success: z.literal(true),
      data: z.object({
        candidates: z.array(boardCandidate),
        analysis: z.object({
          suggestedBoardId: z.string().nullable(),
          suggestedBoardName: z.string().nullable(),
          error: z.string().optional(),
        }),
      }),
    }),
  },
  /** The board (of those sent) and the ticket type the new ticket most likely has; `{}` when off. */
  suggestFields: {
    method: 'POST',
    path: '/suggest-fields',
    body: ticketFieldSuggestionsBody,
    sourceToDerived: { title: {}, description: {} },
    response: z.object({
      success: z.literal(true),
      data: z.object({
        board: z.object({ id: z.string(), confidence: z.number() }).optional(),
        ticketType: z.object({ type: z.string(), confidence: z.number() }).optional(),
      }),
    }),
  },
  /** Moves every live descendant of a Flow run group to backlog. */
  flowGroupBacklog: {
    method: 'POST',
    path: '/:ticketId/flow-groups/:groupId/backlog',
    params: claw.flowGroupBacklog.params,
    response: claw.flowGroupBacklog.response,
  },
  /** Skips every non-terminal descendant of a Flow run group. */
  flowGroupSkip: {
    method: 'POST',
    path: '/:ticketId/flow-groups/:groupId/skip',
    params: claw.flowGroupSkip.params,
    response: claw.flowGroupSkip.response,
  },
  /** Re-runs duplicate detection for a saved ticket; a newly found duplicate is linked. */
  recheckDuplicates: {
    method: 'POST',
    path: '/:ticketId/duplicates/recheck',
    params: ticketId,
    response: z.object({
      success: z.literal(true),
      data: z.object({
        isDuplicate: z.boolean(),
        linkedTicketId: z.string().nullable(),
        candidateCount: z.number(),
        confidence: z.number(),
      }),
    }),
  },
  /** The tags on the ticket's latest tagged email, by category, with each category's tag settings. */
  latestEmailTags: {
    method: 'GET',
    path: '/:ticketId/latest-email-tags',
    params: claw.latestEmailTags.params,
    response: claw.latestEmailTags.response,
  },
  /** Moves a conversation message's attachments onto the ticket. */
  attachmentsFromConversation: {
    method: 'POST',
    path: '/:ticketId/attachments/from-conversation',
    params: claw.attachmentsFromConversation.params,
    body: claw.attachmentsFromConversation.body,
    response: claw.attachmentsFromConversation.response,
  },
  /** Merges the ticket into `targetTicketId` (the source is archived). */
  merge: {
    method: 'POST',
    path: '/:ticketId/merge',
    params: claw.merge.params,
    body: claw.merge.body,
    response: claw.merge.response,
  },
  /** Restores a merged (archived) ticket. */
  unmerge: {
    method: 'POST',
    path: '/:ticketId/unmerge',
    params: claw.unmerge.params,
    response: claw.unmerge.response,
  },
});
