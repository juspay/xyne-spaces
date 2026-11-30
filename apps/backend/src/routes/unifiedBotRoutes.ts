/**
 * Unified Bot Routes
 *
 * Unified API routes for all bot operations.
 * Converges onto single /api/bots namespace.
 */

import { Router } from 'express';
import { authMiddleware } from '@/middleware/auth';
import {
  chatWithBot,
  executeBot,
} from '@/controllers/unifiedBotController';

const router = Router();

// All routes require authentication
router.use(authMiddleware.authenticate);

// GET /bots and GET /bots/:botId are typed routes (src/api/bots).

/**
 * POST /bots/:botId/chat
 * Chat with a bot (streaming SSE response)
 * Body: { message: string }
 */
router.post('/:botId/chat', chatWithBot);

/**
 * POST /bots/:botId/execute
 * Trigger/execute a bot (async queue-based)
 * Body: { channelId, conversationId, parameters? }
 */
router.post('/:botId/execute', executeBot);

export default router;
