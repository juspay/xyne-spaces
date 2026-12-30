import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { TicketPriority } from '../../../enums.js';
import { flowStepVisibilitySchemaShape } from '../../../types.js';
import { clawPage, dateish, queryFlag } from '../../claw-query.js';

// ── Tickets for the Claw MCP (/tickets/claw): the dashboard's ticket routes, app login ──
// Tag names, board names and custom-field values are plaintext by policy; ticket titles are sealed
// in answers, and the create's and the update's description is encrypted.

const ticketId = z.object({ ticketId: z.string().min(1) });
const flowGroup = z.object({ ticketId: z.string().min(1), groupId: z.string().min(1) });

/**
 * The filters a Kanban board's counts are taken over: its view, the board filters and the
 * grouping. Also the dashboard's own POST /tickets/kanban/counts body (KanbanTicketController).
 */
const kanbanCountsBodyObject = z.object({
  viewMode: z.enum(['project', 'board', 'my-tickets', 'user-tickets', 'group-tickets', 'desk']),
  columnType: z.enum(['stage', 'status']).optional(),
  projectId: z.string().optional(),
  boardId: z.string().optional(),
  boardIds: z.array(z.string()).optional(),
  userId: z.string().optional(),
  groupId: z.string().optional(),
  channelId: z.string().optional(),
  deskFilters: z
    .object({
      assignedTo: z.array(z.string()).optional(),
      createdBy: z.array(z.string()).optional(),
      priority: z.array(z.nativeEnum(TicketPriority)).optional(),
      stageName: z.array(z.string()).optional(),
      aiCategory: z.array(z.string()).optional(),
      conversationIds: z.array(z.string()).optional(),
      hasAiDraft: z.boolean().optional(),
      hasSubTickets: z.boolean().optional(),
      userGroups: z.array(z.string()).optional(),
      lastEmailAtStart: z.number().optional(),
      lastEmailAtEnd: z.number().optional(),
      createdAtStart: z.number().optional(),
      createdAtEnd: z.number().optional(),
      conversationLabelId: z.string().optional(),
    })
    .optional(),
  ...flowStepVisibilitySchemaShape,
  filters: z
    .object({
      priority: z.array(z.nativeEnum(TicketPriority)).optional(),
      assignee: z.array(z.string()).optional(),
      userGroups: z.array(z.string()).optional(),
      createdBy: z.array(z.string()).optional(),
      prReviewers: z.array(z.string()).optional(),
      qaAssigned: z.array(z.string()).optional(),
      roleAssignments: z.array(z.object({ roleId: z.string(), userIds: z.array(z.string()) })).optional(),
      dueDateStart: z.number().optional(),
      dueDateEnd: z.number().optional(),
      createdDateStart: z.number().optional(),
      createdDateEnd: z.number().optional(),
      boards: z.array(z.string()).optional(),
      sourceChannels: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
      assigned: z.boolean().optional(),
      created: z.boolean().optional(),
      stages: z.array(z.string()).optional(),
      ticketTypes: z.array(z.string()).optional(),
      merchantIds: z.array(z.string()).optional(),
      dynamicFields: z
        .record(z.string(), z.union([z.array(z.string()), z.object({ start: z.number().optional(), end: z.number().optional() })]))
        .optional(),
    })
    .optional(),
  groupBy: z
    .union([
      z.enum(['none', 'assignee', 'createdBy', 'status', 'priority', 'merchantId']),
      z.object({ type: z.literal('formField'), fieldId: z.string(), fieldName: z.string(), fieldType: z.string() }),
    ])
    .optional(),
  showOverdueOnly: z.boolean().optional(),
});

/** Ticket counts per column, one entry per group. A group may be named by a form field's text, so both names are sealed. */
const kanbanCountsAnswer = z.object({
  groups: z.array(
    z.object({
      groupKey: unreadableString(),
      displayName: unreadableString(),
      totalCount: z.number(),
      stages: z.record(z.string(), z.number()),
      statuses: z.record(z.string(), z.number()),
    }),
  ),
  /** Set when more tickets matched than a form-field count reads: the counts cover the first of them only. */
  truncated: z.boolean().optional(),
});

/** One Flow step row of the Flow Run report, as the dashboard lays it out. */
const flowRunExportRow = z.object({
  sequence: z.number().int().positive(),
  mainTicketId: z.string().max(100),
  mainTicketTitle: z.string().max(500),
  mainTicketStatus: z.string().max(100),
  subTicketId: z.string().max(100),
  subTicketTitle: z.string().max(500),
  subTicketGroup: z.string().max(200),
  subTicketStatus: z.string().max(100),
  lastUpdatedBy: z.string().max(200),
  lastUpdated: z.string().max(100),
});

const flowGroupCounts = { createdCount: z.number(), movedCount: z.number(), unchangedCount: z.number() };

const ticketSummary = { id: z.string(), title: unreadableString(), xyneId: z.string() };

const boardField = z.object({
  fieldName: z.string(),
  fieldType: z.string(),
  required: z.boolean(),
  options: z.array(z.string()),
  /** Shown only when the parent field has this value. */
  shownWhen: z.object({ fieldName: z.string(), equals: z.string() }).optional(),
});

/** One value or several, as a list: a multipart key sent once arrives as a string, repeated as an array. */
const oneOrMany = z
  .union([z.string(), z.array(z.string())], { error: 'must be a string or an array of strings' })
  .transform((value) => (Array.isArray(value) ? value : [value]));

/**
 * The created ticket, passed through whole. Its `title` and `description` are sealed
 * (UnreadableString), so the response marks them; the framework opens them and the answer step
 * re-encrypts them for the caller.
 */
export const ticketCreateAnswer = z.object({ title: unreadableString(), description: unreadableString() }).catchall(z.unknown());

/**
 * A ticket create's body, JSON or multipart (`files`; there `fileMetadata`, `dynamicFields` and
 * `entityLinkContext` are JSON strings): the dashboard's POST /tickets and Claw's POST
 * /tickets/claw. `description` is encrypted (tickets.description is encrypted at rest); no facts,
 * the backend only stores it. Every other field is plaintext and checked by the handler
 * (TicketController.createTicketOutcome), as before.
 */
export const ticketCreateBody = z.object({
  id: z.unknown().optional(),
  title: z.unknown().optional(),
  description: unreadableString().optional(),
  assignedTo: z.unknown().optional(),
  projectId: z.unknown().optional(),
  userGroupId: z.unknown().optional(),
  statusV2: z.unknown().optional(),
  priority: z.unknown().optional(),
  eta: z.unknown().optional(),
  metadata: z.unknown().optional(),
  closedAt: z.unknown().optional(),
  closedBy: z.unknown().optional(),
  sourceConversationId: z.unknown().optional(),
  sourceMessageId: z.unknown().optional(),
  channelId: z.unknown().optional(),
  boardId: z.unknown().optional(),
  excludedChatAttachmentIds: oneOrMany.optional(),
  draftAttachmentIds: oneOrMany.optional(),
  tags: oneOrMany.optional(),
  parentTicketId: z.unknown().optional(),
  ticketType: z.unknown().optional(),
  stageName: z.unknown().optional(),
  fromTicketsTab: z.unknown().optional(),
  fileMetadata: z.unknown().optional(),
  entityLinkContext: z.unknown().optional(),
  dynamicFields: z.unknown().optional(),
  /** The text (STRING) custom fields as one JSON object, name to text; every other type is in dynamicFields. */
  textFields: unreadableString().optional(),
  createdBy: z.unknown().optional(),
  updatedBy: z.unknown().optional(),
});

/**
 * A ticket update's body (TicketController.applyTicketUpdate): the dashboard's POST
 * /tickets/:ticketId and Claw's POST /tickets/claw/:ticketId. `description` is encrypted; no
 * facts, the backend only stores it.
 */
export const ticketUpdateBody = z.object({
  assigneeId: z.string().optional(),
  stage: z.string().optional(),
  groupId: z.string().optional(),
  title: z.string().optional(),
  description: unreadableString().optional(),
  priority: z.string().optional(),
  status: z.string().optional(),
  eta: z.string().optional(),
  tags: z.array(z.string({ error: 'tags must be an array of strings' }), { error: 'tags must be an array of strings' }).optional(),
  formFields: z.record(z.string(), z.unknown(), { error: 'formFields must be an object keyed by field name' }).nullable().optional(),
  dynamicFields: z.record(z.string(), z.unknown(), { error: 'formFields must be an object keyed by field name' }).nullable().optional(),
  /** The text (STRING) custom fields as one JSON object, name to text; every other type is in formFields. */
  textFields: unreadableString().optional(),
});

// ── Ticket reads (list, refs, one ticket) ──

/** A comma-separated query value as a list (blank entries dropped), at most `max` entries. */
const csv = (max: number) =>
  z
    .string()
    .optional()
    .transform((value) => (value ? value.split(',').map((item) => item.trim()).filter(Boolean) : []))
    .pipe(z.array(z.string()).max(max, `at most ${max} values`));

const queryDate = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO 8601 date')
  .optional();

/** A user a ticket names; null when the caller cannot see them. */
const ticketPerson = z.object({ id: z.string(), name: z.string(), email: z.string() }).nullable();

/**
 * A ticket as Claw reads it: its columns, with its people, board, project, tags, related tickets
 * and custom-field values joined (each read with the caller's ACL). A custom field's `value` is
 * text: lists (MULTI_SELECT, USER ids) joined with ", ". `description` (sealed) only where the route says so.
 */
const clawTicket = z.object({
  id: z.string(),
  xyneId: z.string(),
  title: unreadableString(),
  statusV2: z.string(),
  priority: z.string(),
  stageName: z.string(),
  ticketType: z.string().nullable(),
  eta: dateish.nullable(),
  createdAt: dateish,
  updatedAt: dateish,
  firstRespondedAt: dateish.nullable(),
  closedAt: dateish.nullable(),
  channelId: z.string(),
  conversationId: z.string(),
  boardId: z.string(),
  projectId: z.string(),
  userGroupId: z.string().nullable(),
  merchantId: z.string().nullable(),
  aiCategory: z.string().nullable(),
  aiSubCategory: z.string().nullable(),
  isArchived: z.boolean(),
  assignedTo: z.string().nullable(),
  createdBy: z.string(),
  updatedBy: z.string(),
  closedBy: z.string().nullable(),
  assignedToUser: ticketPerson,
  createdByUser: ticketPerson,
  updatedByUser: ticketPerson,
  closedByUser: ticketPerson,
  board: z.object({ id: z.string(), name: z.string() }).nullable(),
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  tags: z.array(z.string()),
  /** The related/duplicate tickets (referenceTicket), in order; `xyneId` null when the caller cannot see one. */
  relatedTickets: z.array(z.object({ id: z.string(), xyneId: z.string().nullable() })),
  customFields: z.array(
    z.object({
      fieldId: z.string(),
      fieldName: z.string().nullable(),
      fieldType: z.string().nullable(),
      value: unreadableString(),
    }),
  ),
  description: unreadableString().optional(),
});

/** The ids a ticket is found by, and where it lives: no description. */
const ticketRef = z.object({
  id: z.string(),
  xyneId: z.string(),
  title: unreadableString(),
  channelId: z.string(),
  conversationId: z.string(),
  boardId: z.string(),
  projectId: z.string(),
});

/** `/tickets/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * A new ticket (201), the dashboard's create (TicketController.createTicketOutcome) as the Claw
   * app; claw sends `description` through the apps transit proxy, which encrypts it. The answer is
   * the created ticket, passed through whole.
   */
  create: {
    method: 'POST',
    path: '',
    body: ticketCreateBody,
    sourceToDerived: { description: {}, textFields: {} },
    response: ticketCreateAnswer,
  },
  /**
   * The caller's tickets matching every filter given (lists are comma-separated, any value
   * matches), newest `orderBy` first by default. People filters take user ids or emails;
   * `unresolved` lists the emails no user matched (a filter none of whose values matched answers
   * no tickets). `search` matches the xyneId (the title is sealed). `description` only with `withDescription`.
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      search: z.string().trim().optional(),
      statuses: csv(20),
      priorities: csv(20),
      boardIds: csv(100),
      projectIds: csv(100),
      stageNames: csv(100),
      channelIds: csv(100),
      merchantIds: csv(100),
      /** Ignored when `merchantIds` is given. */
      hasMerchantId: queryFlag.optional(),
      tags: csv(100),
      userGroupIds: csv(100),
      ticketTypes: csv(100),
      aiCategories: csv(100),
      assignedTo: csv(100),
      createdBy: csv(100),
      /** Assigned to OR created by any of them. */
      assignedOrCreatedBy: csv(100),
      prReviewers: csv(100),
      qaAssigned: csv(100),
      /** Omitted: archived and live tickets alike. */
      archived: queryFlag.optional(),
      createdAfter: queryDate,
      createdBefore: queryDate,
      dueAfter: queryDate,
      dueBefore: queryDate,
      orderBy: z.enum(['updatedAt', 'createdAt']).default('updatedAt'),
      order: z.enum(['asc', 'desc']).default('desc'),
      withDescription: queryFlag.optional(),
      ...clawPage(),
    }),
    response: z.object({ tickets: z.array(clawTicket), unresolved: z.array(z.string()) }),
  },
  /**
   * Tickets by any of their ids, xyneIds or conversation ids (a lookup: a ticket matching any
   * value is answered), without their description: for links and checks.
   */
  refs: {
    method: 'GET',
    path: '/refs',
    query: z.object({ ids: csv(100), xyneIds: csv(100), conversationIds: csv(100) }),
    response: z.object({ tickets: z.array(ticketRef) }),
  },
  /** Kanban counts for the active view, filters and grouping; a desk view names its channel. */
  kanbanCounts: {
    method: 'POST',
    path: '/kanban/counts',
    body: kanbanCountsBodyObject.refine((body) => body.viewMode !== 'desk' || !!body.channelId, 'channelId is required for desk counts'),
    response: kanbanCountsAnswer,
  },
  /** The same counts over the tickets one SDLC track holds (a track spans boards). */
  kanbanTrackCounts: {
    method: 'POST',
    path: '/kanban/track-counts',
    body: kanbanCountsBodyObject
      .omit({ viewMode: true, projectId: true, boardId: true, userId: true, groupId: true })
      .extend({ channelId: z.string(), trackId: z.string() }),
    response: kanbanCountsAnswer,
  },
  /** The Flow Run report as a PDF, drawn from the rows sent (nothing is read or stored). */
  flowRunExportPdf: {
    method: 'POST',
    path: '/flow-run-export/pdf',
    body: z.object({ title: z.string().trim().min(1).max(200), rows: z.array(flowRunExportRow).min(1).max(10_000) }),
    response: z.never(),
    file: true,
  },
  /** Boards holding tickets the caller created or is assigned (support tickets excluded). */
  myBoardIds: {
    method: 'GET',
    path: '/my-board-ids',
    response: z.object({
      boardIds: z.array(z.string()),
      boards: z.array(z.object({ id: z.string(), name: z.string(), projectId: z.string().optional() })),
    }),
  },
  boardFields: {
    method: 'GET',
    path: '/board-fields',
    // Required by the controller, which answers its own "boardId is required".
    query: z.object({ boardId: z.string().optional() }),
    response: z.object({
      boardId: z.string(),
      boardName: z.string(),
      formId: z.string().nullable(),
      fields: z.array(boardField),
    }),
  },
  /** Workflow runs by type and status over a time range (`timeRange`, or `startDate`/`endDate`). */
  workflowMetrics: {
    method: 'GET',
    path: '/workflow-metrics',
    query: z.object({ timeRange: z.string().optional(), startDate: z.string().optional(), endDate: z.string().optional() }),
    response: z.object({
      success: z.literal(true),
      data: z.array(z.object({ workflowType: z.string().nullable(), status: z.string(), _count: z.object({ id: z.number() }) })),
      timestamp: z.string(),
    }),
  },
  /** Add and/or remove tags across up to 1000 tickets of the caller's workspace. */
  bulkTags: {
    method: 'POST',
    path: '/bulk-tags',
    // Checked by the controller, which answers its own 400s (TicketController.bulkUpdateTicketTags).
    body: z.object({ ticketIds: z.unknown().optional(), addTags: z.unknown().optional(), removeTags: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      updated: z.array(z.object({ ticketId: z.string(), added: z.array(z.string()), removed: z.array(z.string()) })),
      unchanged: z.array(z.string()),
      skipped: z.array(z.string()),
      totalAdded: z.number(),
      totalRemoved: z.number(),
    }),
  },
  /** Moves every live descendant of a Flow run group to backlog. */
  flowGroupBacklog: {
    method: 'POST',
    path: '/:ticketId/flow-groups/:groupId/backlog',
    params: flowGroup,
    response: z.object({ ...flowGroupCounts, backloggedCount: z.number() }),
  },
  /** Skips every non-terminal descendant of a Flow run group. */
  flowGroupSkip: {
    method: 'POST',
    path: '/:ticketId/flow-groups/:groupId/skip',
    params: flowGroup,
    response: z.object(flowGroupCounts),
  },
  /** The tags on the ticket's latest tagged email, by category, with each category's tag settings. */
  latestEmailTags: {
    method: 'GET',
    path: '/:ticketId/latest-email-tags',
    params: ticketId,
    response: z.object({
      groups: z.array(
        // Read from the stored tags config as saved: settings it never had are absent or null.
        z.object({
          category: z.string(),
          color: z.string().nullish(),
          /** `reason` is sealed (Tag.reason). */
          tags: z.array(z.object({ tag: z.string(), reason: unreadableString().nullish() })),
          configOptions: z
            .object({
              method: z.string().nullish(),
              allowedTags: z.array(z.string()),
              maxCount: z.number().nullish(),
              isNewTagAllowed: z.boolean().nullish(),
            })
            .optional(),
        }),
      ),
    }),
  },
  attachmentsFromConversation: {
    method: 'POST',
    path: '/:ticketId/attachments/from-conversation',
    params: z.object({ ticketId: z.string().min(1) }),
    body: z.object({
      sourceConversationId: z.string().min(1, 'sourceConversationId is required'),
      sourceMessageId: z.string().min(1).optional(),
    }),
    response: z.object({ count: z.number() }),
  },
  /** Publishes (or updates) a Release or Hotfix ticket's report canvas and its thread message. */
  releaseReportPublish: {
    method: 'POST',
    path: '/:ticketId/release-report/publish',
    params: ticketId,
    response: z.object({
      success: z.boolean(),
      partialFailure: z.boolean(),
      action: z.enum(['created', 'updated']),
      canvasUrl: z.string(),
      version: z.number(),
      warning: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  /** Merges the ticket into `targetTicketId` (the source is archived). */
  merge: {
    method: 'POST',
    path: '/:ticketId/merge',
    params: ticketId,
    // Checked by the controller, which answers its own "targetTicketId is required".
    body: z.object({ targetTicketId: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), mappingId: z.string(), targetTicket: z.object(ticketSummary) }),
  },
  /** Restores a merged (archived) ticket. */
  unmerge: {
    method: 'POST',
    path: '/:ticketId/unmerge',
    params: ticketId,
    response: z.object({
      success: z.literal(true),
      restoredTicket: z.object({ ...ticketSummary, isArchived: z.literal(false) }),
    }),
  },
  /**
   * Starts a canvas that an agent fills in from a desk ticket's thread (its chat, its emails, or
   * both; with `includeMerged`, the threads of tickets merged into it too). Answers the new,
   * still-empty canvas at once. Also the dashboard's own POST /tickets/:ticketId/canvas body.
   */
  canvasFromThread: {
    method: 'POST',
    path: '/:ticketId/canvas',
    params: ticketId,
    body: z.object({ scope: z.enum(['chat', 'email', 'both']), includeMerged: z.boolean().default(false) }),
    response: z.object({ canvasId: z.string() }),
  },
  /** One ticket by its id or its xyneId (the id is tried first), with its description; null when the caller cannot see it. */
  get: {
    method: 'GET',
    path: '/:ticketId',
    params: ticketId,
    response: z.object({ ticket: clawTicket.extend({ description: unreadableString() }).nullable() }),
  },
  /**
   * A ticket's update. `description` is encrypted (tickets.description is encrypted at rest; claw
   * sends it through the apps transit proxy, which encrypts it). No facts: the backend only stores it.
   */
  update: {
    method: 'POST',
    path: '/:ticketId',
    params: z.object({ ticketId: z.string().min(1) }),
    body: ticketUpdateBody,
    sourceToDerived: { description: {}, textFields: {} },
    response: z.object({ success: z.literal(true), updated: z.array(z.string()) }),
  },
});
