import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { replyToConversationClient } from '@xyne/shared';
import { ConversationController } from '../controllers/conversationController';
import { uploadMultiple } from '../middleware/upload';
import { encryptedRoute } from '../middleware/encryptedRoute';

const router = Router();
const conversationController = new ConversationController();

const encryptedReply = encryptedRoute(replyToConversationClient, {
  resolveWorkspaceId: async (req) => req.user!.workspaceId,
});

// The thread list, reply drafts, recently visited conversations, a message or conversation for
// mobile prefetch, and agent progress/cancel are typed routes (api.conversations,
// src/api/routes.ts), answered before this router.

// Keep replyToConversation for file upload handling
// encryptedRoute runs after multer (it fills req.body); see middleware/encryptedRoute.ts for
// the request (CEK → DEK) and response (DEK → CEK) steps.
router.post('/:conversationId/messages', trackHttpHandler(uploadMultiple), ...encryptedReply, trackHttpHandler(conversationController.replyToConversation));

// Disabled (LLM)
// router.get('/:conversationId/summary', conversationController.getSummary);

// Disabled (LLM)
// router.get('/:conversationId/recommendation', conversationController.getRecommendation);

// Update message content (for ticket suggestion → ticket created flow)
// Disabled (LLM)
// router.put('/:conversationId/messages/:messageId/ticket-suggestion', conversationController.updateTicketSuggestion);

// Mark a Pulse actionable item as sent (moves pulseItem → pulseSent in frontmatter)
// Disabled (LLM)
// router.put('/:conversationId/messages/:messageId/pulse-item', conversationController.markPulseItemAsSent);

// Update a Pulse merchant entry in the message frontmatter (user corrects auto-detected merchant)
// Disabled (LLM)
// router.put('/:conversationId/messages/:messageId/pulse-merchant', conversationController.updatePulseMerchant);

export default router;
