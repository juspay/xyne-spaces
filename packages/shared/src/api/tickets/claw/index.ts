import { route } from '../../../enc-contracts/api-route.js';
import { unreadableString } from '../../../enc-contracts/unreadable-string.js';
import { z } from 'zod';

// ── Tickets for the Claw MCP (/tickets/claw): board fields, attachment transfer, update ──
// The rest of /tickets/claw (the whole tickets router) is not moved.

const boardField = z.object({
  fieldName: z.string(),
  fieldType: z.string(),
  required: z.boolean(),
  options: z.array(z.string()),
  /** Shown only when the parent field has this value. */
  shownWhen: z.object({ fieldName: z.string(), equals: z.string() }).optional(),
});

/** `/tickets/claw`. Key order is the mount order. */
export const claw = route('/claw', {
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
  /**
   * A ticket's update. `description` is encrypted (tickets.description is encrypted at rest; claw
   * sends it through the apps transit proxy, which encrypts it). No facts: the backend only stores it.
   */
  update: {
    method: 'PATCH',
    path: '/:ticketId',
    params: z.object({ ticketId: z.string().min(1) }),
    body: z.object({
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
    }),
    sourceToDerived: { description: {} },
    response: z.object({ success: z.literal(true), updated: z.array(z.string()) }),
  },
});
