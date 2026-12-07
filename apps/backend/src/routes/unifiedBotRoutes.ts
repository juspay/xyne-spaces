import { trackHttpHandler } from '@/utils/httpWork';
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
router.post('/:botId/chat', trackHttpHandler(chatWithBot));

// POST /bots/:botId/execute is a typed route (api.bots.execute), served by the API router.

export default router;
