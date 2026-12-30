import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { derive } from '../../../../core/extractors.js';
import { unreadableJson, unreadableString } from '../../../../core/unreadable-string.js';
import { TicketPriority, TicketStatusV2 } from '../../../enums.js';

/**
 * The channel ids of a listBySender query: `channelIds` (comma-separated), `channelId`
 * (repeated or single), each once, in that order.
 */
function listBySenderChannelIds(query: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  const channelIdsParam = query.channelIds;
  if (typeof channelIdsParam === 'string' && channelIdsParam.trim()) {
    for (const part of channelIdsParam.split(',')) {
      const trimmed = part.trim();
      if (trimmed) ids.add(trimmed);
    }
  }
  const channelIdParam = query.channelId;
  if (Array.isArray(channelIdParam)) {
    for (const value of channelIdParam) {
      if (typeof value === 'string' && value.trim()) ids.add(value.trim());
    }
  } else if (typeof channelIdParam === 'string' && channelIdParam.trim()) {
    ids.add(channelIdParam.trim());
  }
  return [...ids];
}

const dateish = z.union([z.date(), z.string()]);

// ─── Ticket writes (bot token): the bodies TicketController checked, moved here. Plain text: the
// ticket fields are stored as sent (the description is encrypted at rest by the database layer),
// except `textFields`: the text (STRING) custom fields as one UnreadableString JSON object, name to text.
// Every other custom field type is in dynamicFields.

/** createTicket's body. */
const createTicketBody = z
  .object({
    title: z.string().min(1, 'Title is required').trim(),
    description: z.string().min(1, 'Description is required').trim(),
    projectId: z.string().min(1, 'Project ID is required').trim(),
    boardId: z.string().min(1, 'Board ID is required').trim(),
    channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
    channelName: z.string().min(1, 'Channel name is required').trim().optional(),
    text: z.string().trim().optional(),
    priority: z.nativeEnum(TicketPriority).optional(),
    assignedToEmail: z.string().email('Invalid email format').trim().optional(),
    assignedUserGroupAlias: z.string().trim().optional(),
    stageName: z.string().trim().optional(),
    eta: z.string().datetime({ message: 'ETA must be a valid ISO 8601 date string' }).optional(),
    ticketType: z.string().trim().optional(),
    dynamicFields: z.record(z.string(), z.unknown()).optional(),
    textFields: unreadableString().optional(),
  })
  .refine((data) => !!data.channelId || !!data.channelName, { message: 'Either channelId or channelName is required', path: ['channelId'] })
  .refine((data) => !data.eta || new Date(data.eta) > new Date(), { message: 'ETA must be a future date', path: ['eta'] });

/** updateTicket's body: the ticket, its channel, and at least one change. */
const updateTicketBody = z
  .object({
    ticketId: z.string().min(1, 'Ticket ID is required').trim(),
    channelId: z.string().trim().optional(),
    channelName: z.string().trim().optional(),
    conversationId: z.string().trim().optional(),
    assigneeId: z.string().trim().nullable().optional(),
    assignedToEmail: z.string().email('Invalid email format').trim().optional(),
    stageName: z.string().trim().optional(),
    statusV2: z.nativeEnum(TicketStatusV2).optional(),
    groupId: z.string().trim().nullable().optional(),
    assignedUserGroupAlias: z.string().trim().optional(),
    title: z.string().min(1, 'Title cannot be empty').trim().optional(),
    description: z.string().min(1, 'Description cannot be empty').trim().optional(),
    priority: z.nativeEnum(TicketPriority).optional(),
    eta: z.union([z.string().datetime({ message: 'ETA must be a valid ISO 8601 date string' }), z.null()]).optional(),
    ticketType: z.string().trim().optional(),
    boardId: z.string().min(1, 'Board ID cannot be empty').trim().optional(),
    isArchived: z.boolean().optional(),
    tags: z.array(z.string().trim().min(1, 'Tags cannot be empty')).optional(),
    dynamicFields: z.record(z.string(), z.unknown()).optional(),
    textFields: unreadableString().optional(),
  })
  .refine((data) => !!data.channelId || !!data.channelName || !!data.conversationId, {
    message: 'Either channelId, channelName, or conversationId is required',
    path: ['channelId'],
  })
  .refine(
    (data) =>
      !!(
        data.assigneeId ||
        data.assignedToEmail ||
        data.stageName ||
        data.groupId ||
        data.title ||
        data.description ||
        data.priority ||
        data.eta ||
        data.ticketType ||
        data.statusV2 ||
        data.boardId ||
        data.assignedUserGroupAlias ||
        data.isArchived !== undefined ||
        data.tags ||
        data.dynamicFields ||
        data.textFields
      ),
    { message: 'At least one field to update is required', path: ['assigneeId'] },
  )
  .refine((data) => !(data.assigneeId && data.assignedToEmail), {
    message: 'Provide either assigneeId or assignedToEmail, not both',
    path: ['assigneeId'],
  })
  .refine((data) => !data.eta || data.eta === null || new Date(data.eta) > new Date(), { message: 'ETA must be a future date', path: ['eta'] })
  .refine((data) => !(data.boardId && data.stageName), {
    message: 'boardId and stageName cannot be updated in the same request',
    path: ['boardId'],
  });

/** createEmailTicket's body. */
const createEmailTicketBody = z.object({
  channelId: z.string().min(1, 'channelId is required').trim(),
  subject: z.string().min(1, 'subject is required').trim(),
  body: z.string().min(1, 'body is required').trim(),
  senderEmail: z.string().email('senderEmail must be a valid email').trim(),
  boardId: z.string().min(1, 'boardId must not be empty').trim().optional(),
  priority: z.nativeEnum(TicketPriority).optional(),
  assignedToEmail: z.string().email('Invalid email format').trim().optional(),
  assignedUserGroupAlias: z.string().trim().optional(),
  stageName: z.string().trim().optional(),
  ticketType: z.string().trim().optional(),
});

/**
 * appDeskInbound's body, JSON or multipart (`files`; `thumbnails` are accepted and ignored).
 * `subject`, `body` and the form values are sealed: the handler decides on facts.
 * A multipart `additionalFormFields` that is not a JSON object answers a validation error, not a 400.
 */
const appDeskInboundBody = z.object({
  channelId: z.string().min(1, 'channelId is required').trim(),
  threadId: z.string().min(1, 'threadId is required').trim(),
  externalId: z.string().min(1).trim().optional(),
  subject: unreadableString(z.string().trim().min(1, 'subject is required')),
  body: unreadableString(z.string().trim()).optional(),
  senderName: z.string().trim().optional(),
  senderEmail: z.string().email('senderEmail must be a valid email when provided').trim().optional(),
  // The whole object, sealed as one JSON string (JSON and multipart alike).
  additionalFormFields: unreadableJson(z.record(z.string(), z.unknown())).optional(),
  timestamp: z.string().datetime({ offset: true, message: 'timestamp must be an ISO 8601 timestamp' }).optional(),
  assignedToEmail: z.string().email('Invalid email format').trim().optional(),
  assignedUserGroupAlias: z.string().trim().optional(),
});

/**
 * The body of updateFormField / disableEmailSend / enableEmailSend: checked by the handler, which
 * answers its own 400s (`ticketId is required`, ...), as before. The channel fields are checked by
 * the channel access check.
 */
const ticketChannelFields = {
  ticketId: z.unknown().optional(),
  channelId: z.unknown().optional(),
  channelName: z.unknown().optional(),
  conversationId: z.unknown().optional(),
};

/** A scalar or a list, as a list: `field: "a"` and `field: ["a","b"]` both filter. */
const toArrayFilter = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === undefined ? undefined : Array.isArray(value) ? value : [value]), z.array(schema));

/** list/search's `filters`: core ticket columns and tags. Custom form fields go in `customFields`. */
const ticketSearchFilters = z
  .object({
    statusV2: toArrayFilter(z.nativeEnum(TicketStatusV2)).optional(),
    priority: toArrayFilter(z.nativeEnum(TicketPriority)).optional(),
    stageName: toArrayFilter(z.string().trim().min(1)).optional(),
    ticketType: toArrayFilter(z.string().trim().min(1)).optional(),
    assignedTo: toArrayFilter(z.string().trim().min(1)).optional(),
    createdBy: toArrayFilter(z.string().trim().min(1)).optional(),
    userGroupId: toArrayFilter(z.string().trim().min(1)).optional(),
    tags: toArrayFilter(z.string().trim().min(1)).optional(),
    merchantId: toArrayFilter(z.string().trim().min(1)).optional(),
    hasMerchantId: z.boolean().optional(),
    isArchived: z.boolean().optional(),
    createdAfter: z.string().datetime({ message: 'createdAfter must be an ISO 8601 date string' }).optional(),
    createdBefore: z.string().datetime({ message: 'createdBefore must be an ISO 8601 date string' }).optional(),
  })
  .strict();

/** list/search's body: a scope (channel, boards, project, or a merchant filter), filters, a page. */
const ticketSearchBody = z
  .object({
    channelId: z.string().min(1, 'channelId must not be empty').trim().optional(),
    boardIds: z.array(z.string().min(1, 'boardIds must not contain empty values').trim()).min(1, 'boardIds must not be empty').optional(),
    projectId: z.string().min(1, 'projectId must not be empty').trim().optional(),
    senderEmail: z.string().email('senderEmail must be a valid email').trim().optional(),
    senderName: z.string().trim().min(1, 'senderName must not be empty').optional(),
    filters: ticketSearchFilters.optional(),
    customFields: z.record(z.string(), z.unknown()).optional(),
    includeCustomFields: z.boolean().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    const hasChannel = typeof data.channelId === 'string' && data.channelId.length > 0;
    const hasBoards = Array.isArray(data.boardIds) && data.boardIds.length > 0;
    const hasProject = typeof data.projectId === 'string' && data.projectId.length > 0;
    // A merchant filter is a narrow, indexed predicate, so it may stand in for a scope and search
    // the whole workspace (still bounded by the workspace in the handler).
    const hasMerchantScope =
      (Array.isArray(data.filters?.merchantId) && data.filters.merchantId.length > 0) || data.filters?.hasMerchantId === true;
    if (!hasChannel && !hasBoards && !hasProject && !hasMerchantScope) {
      ctx.addIssue({
        code: 'custom',
        path: ['channelId'],
        message: 'At least one of channelId, boardIds, projectId, filters.merchantId, or filters.hasMerchantId: true is required',
      });
    }
    // customFields is an expensive post-filter: a board or project scope bounds it.
    if (data.customFields && Object.keys(data.customFields).length > 0 && !hasBoards && !hasProject) {
      ctx.addIssue({ code: 'custom', path: ['boardIds'], message: 'boardIds or projectId is required when customFields are provided' });
    }
  });

/** A stored email attachment of a ticket's thread; the file name is sealed. */
const ticketEmailAttachment = z.object({
  id: z.string(),
  originalFilename: unreadableString(),
  mimetype: z.string(),
  size: z.number(),
  url: z.string(),
  storagePath: z.string(),
  thumbnailUrl: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  createdAt: dateish,
  conversationId: z.string().nullable(),
});

/** A ticket's custom form data. Every field's value is text, whatever its type (lists joined by `, `), and sealed. */
const customFormData = z.looseObject({ fields: z.array(z.looseObject({ value: unreadableString().nullable() })) });

/** What updateFormField answers. */
const formFieldUpdated = z.object({ success: z.literal(true), fieldName: z.string(), ticketId: z.string() });
/** What disableEmailSend / enableEmailSend answer. */
const emailSendToggled = z.object({ success: z.literal(true), ticketId: z.string(), emailReplyEnabled: z.boolean() });

/** `/apps/ticket`: ticket boards and tickets, for bots. Key order is the mount order. */
export const ticket = route('/ticket', {
  /** GET /apps/ticket/boards */
  boards: {
    method: 'GET',
    path: '/boards',
    query: z.object({ projectId: z.string().min(1, 'projectId must not be empty').trim().optional() }),
    response: z.object({
      boards: z.array(
        z.object({
          boardId: z.string(),
          name: z.string(),
          boardType: z.string(),
          description: z.string().nullable(),
          projectId: z.string(),
          createdAt: z.union([z.date(), z.string()]),
          updatedAt: z.union([z.date(), z.string()]).nullable(),
        }),
      ),
    }),
  },
  /** GET /apps/ticket/boards/:boardId/stages */
  boardStages: {
    method: 'GET',
    path: '/boards/:boardId/stages',
    params: z.object({ boardId: z.string().min(1, 'boardId is required').trim() }),
    response: z.object({
      boardId: z.string(),
      boardName: z.string(),
      projectId: z.string().nullable(),
      stages: z.array(
        z.object({
          stageId: z.string(),
          name: z.string(),
          sequenceNumber: z.number(),
          eta: z.number().nullable(),
          defaultTicketStatusV2: z.string(),
        }),
      ),
    }),
  },
  /** GET /apps/ticket/listBySender: tickets a sender raised in channels the bot is in. */
  listBySender: {
    method: 'GET',
    path: '/listBySender',
    query: z.preprocess(
      (query) => {
        const q = (query ?? {}) as Record<string, unknown>;
        return { senderEmail: q.senderEmail, limit: q.limit, cursor: q.cursor, channelIds: listBySenderChannelIds(q) };
      },
      z.object({
        channelIds: z.array(z.string().min(1, 'channelId must not be empty').trim()).min(1, {
          message: 'At least one channelId is required (channelId, repeated channelId, or channelIds)',
        }),
        senderEmail: z.string().email('senderEmail must be a valid email').trim(),
        limit: z
          .string()
          .optional()
          .transform((val) => (val ? parseInt(val, 10) : 20)),
        cursor: z.string().optional(),
      }),
    ),
    response: z.object({
      items: z.array(z.looseObject({ title: unreadableString() })),
      nextCursor: z.string().nullable().optional(),
      hasMore: z.boolean(),
    }),
  },
  /** POST /apps/ticket/createTicket (201): a ticket with its conversation, in a channel the bot is in. */
  createTicket: {
    method: 'POST',
    path: '/createTicket',
    body: createTicketBody,
    sourceToDerived: { textFields: {} },
    response: z.object({
      eventType: z.string(),
      ticketId: z.string(),
      xyneId: z.string(),
      conversationId: z.string(),
      messageId: z.string(),
      assignedTo: z.string().nullable().optional(),
    }),
  },
  /** POST /apps/ticket/createEmailTicket (201): an email-desk ticket on behalf of an external sender. */
  createEmailTicket: {
    method: 'POST',
    path: '/createEmailTicket',
    body: createEmailTicketBody,
    response: z.object({
      ticketId: z.string().optional(),
      xyneId: z.string().optional(),
      conversationId: z.string().optional(),
      assignedTo: z.string().nullable().optional(),
    }),
  },
  /**
   * POST /apps/ticket/appDeskInbound: a message from an app desk, JSON or multipart (`files`). A new
   * thread is a new ticket (201, `isNew: true`); a known thread gets the message appended (200).
   */
  appDeskInbound: {
    method: 'POST',
    path: '/appDeskInbound',
    body: appDeskInboundBody,
    sourceToDerived: {
      subject: { subjectPriority: derive.subjectPriority },
      body: { meetLinks: derive.meetLinks },
      additionalFormFields: {},
    },
    response: z.object({
      ticketId: z.string().optional(),
      xyneId: z.string().optional(),
      conversationId: z.string().optional(),
      isNew: z.boolean(),
      assignedTo: z.string().nullable().optional(),
      validationErrors: z.array(z.object({ error: z.string(), code: z.string() })).optional(),
    }),
  },
  /** POST /apps/ticket/updateTicket */
  updateTicket: {
    method: 'POST',
    path: '/updateTicket',
    body: updateTicketBody,
    sourceToDerived: { textFields: {} },
    response: z.object({ success: z.literal(true) }),
  },
  /** POST /apps/ticket/updateFormField: one custom form field of a ticket, by field name. */
  updateFormField: {
    method: 'POST',
    path: '/updateFormField',
    body: z.object({ ...ticketChannelFields, fieldName: z.unknown().optional(), fieldValue: z.unknown().optional() }),
    response: formFieldUpdated,
  },
  /** POST /apps/ticket/disableEmailSend */
  disableEmailSend: {
    method: 'POST',
    path: '/disableEmailSend',
    body: z.object(ticketChannelFields),
    response: emailSendToggled,
  },
  /** POST /apps/ticket/enableEmailSend */
  enableEmailSend: {
    method: 'POST',
    path: '/enableEmailSend',
    body: z.object(ticketChannelFields),
    response: emailSendToggled,
  },
  /** POST /apps/ticket/list/search: tickets by scope and filters, newest first, a page at a time. */
  search: {
    method: 'POST',
    path: '/list/search',
    body: ticketSearchBody,
    response: z.object({
      items: z.array(z.looseObject({ title: unreadableString().optional(), customFormData: customFormData.nullish() })),
      nextCursor: z.string().optional(),
      hasMore: z.boolean(),
    }),
  },
  /**
   * GET /apps/ticket/:ticketId/conversation (a ticket id or xyneId): the ticket's email thread, oldest
   * first, a page at a time. Before `info`. Attachment file names are sealed.
   */
  conversation: {
    method: 'GET',
    path: '/:ticketId/conversation',
    params: z.object({ ticketId: z.string() }),
    query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().optional() }),
    response: z.object({
      ticketId: z.string(),
      xyneId: z.string(),
      conversationId: z.string(),
      channelId: z.string(),
      items: z.array(
        z.object({
          id: z.string(),
          type: z.string(),
          /** Sealed (Email.subject / Email.body): converted to the caller's key. */
          subject: unreadableString(),
          body: unreadableString(),
          to: z.array(z.string()),
          from: z.string(),
          cc: z.array(z.string()),
          bcc: z.array(z.string()),
          replyTo: z.array(z.string()),
          externalThreadId: z.string(),
          externalMessageId: z.string(),
          sentByUserId: z.string().nullable(),
          attachments: z.array(ticketEmailAttachment),
          createdAt: dateish,
          updatedAt: dateish,
        }),
      ),
      nextCursor: z.string().optional(),
      hasMore: z.boolean(),
    }),
  },
  /**
   * GET /apps/ticket/:xyneId (a xyneId or an id): the ticket row with its users, custom form data and
   * history. Last: its one-segment `:xyneId` would capture `/boards`, `/listBySender` and the other literal paths. The
   * description is sealed; a DESCRIPTION history row's change is sealed too (its `{ field,
   * oldValue, newValue }` as JSON text), so it comes as `valueText`, with `value` null.
   */
  info: {
    method: 'GET',
    path: '/:xyneId',
    params: z.object({ xyneId: z.string() }),
    query: z.object({ historyLimit: z.string().optional() }),
    response: z.looseObject({
      title: unreadableString(),
      description: unreadableString().nullable(),
      customFormData: customFormData.nullish(),
      history: z.array(z.looseObject({ value: z.unknown(), valueText: unreadableString().optional() })),
    }),
  },
});
