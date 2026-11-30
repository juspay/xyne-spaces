import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Tickets for the Claw MCP (/tickets/claw): board fields and attachment transfer ──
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
});
