import { Router } from 'express';
import { ChannelController } from '../controllers/channelController';
import { ConversationController } from '../controllers/conversationController';
import { uploadMultiple } from '../middleware/upload';
// Typed routes: src/api (the router tree), contracts in @xyne/shared (packages/shared/src/api).


const router = Router();
const channelController = new ChannelController();
const conversationController = new ConversationController();

// Not moved yet: creating a channel, a conversation (file uploads) and sharing an agent conversation.
router.post('/', channelController.createChannel);

// Conversation Routes (nested under channels)
router.post('/:channelId/conversations', uploadMultiple, conversationController.createConversation);

export default router;
