import { Router } from 'express';
import { xyneAIControllerV2 } from '@/controllers/xyneAIControllerV2';
import { authMiddleware } from '@/middleware/auth';
import { chatProjectsLimiter, designSharesLimiter } from '@/middleware/rateLimiters';

const router = Router();

/**
 * Xyne AI Routes
 *
 * Base path: /api/xyne-ai
 *
 * All Ask AI traffic runs on the claw service (V2). The legacy JAF-based V1
 * loop and its session/memory/research-agent endpoints were removed.
 *
 * Only the streaming (SSE) and rate-limited routes are still here; the rest are
 * typed routes (packages/shared/src/api/xyne-ai, api.xyneAi).
 */

/**
 * Main Xyne AI endpoint
 *
 * POST /api/xyne-ai
 *
 * Body:
 * {
 *   "query": "string (required) - the user's question",
 *   "session_id": "string (optional) - UUID for session continuity",
 *   "channel_ids": "string[] (optional) - the channel context",
 *   "conversation_id": "string (optional) - the thread context"
 * }
 *
 * Response: Server-Sent Events stream
 */
router.post('/', xyneAIControllerV2.query);

// Note: Webhook endpoints (/v2/callback, /v2/progress) have been removed.
// Now using SSE streaming via claw-auth's /run/stream endpoint.
// Events flow: xyne-claw → claw-auth (internal) → Spaces backend (SSE) → Frontend (SSE)

// SSE proxy to claw-auth's live stream — lets a reloaded Spaces AI tab re-attach
// to an in-flight run and stream the answer instead of waiting for `done`.
router.get('/v2/conversations/:convId/live', authMiddleware.authenticate, xyneAIControllerV2.streamConversationLive);

// Chat projects. `reorder` is declared before `/:projectId` so it is never
// read as an id.
// chatProjectsLimiter is keyed by user rather than IP: these are authenticated
// routes, and an IP-keyed budget would be shared by everyone behind one office
// NAT. It runs before authenticate so an unauthenticated flood is also capped.
router.get('/v2/chat-projects', chatProjectsLimiter, authMiddleware.authenticate, xyneAIControllerV2.listChatProjects);
router.post('/v2/chat-projects', chatProjectsLimiter, authMiddleware.authenticate, xyneAIControllerV2.createChatProject);
router.put('/v2/chat-projects/reorder', chatProjectsLimiter, authMiddleware.authenticate, xyneAIControllerV2.reorderChatProjects);
router.get('/v2/chat-projects/:projectId', chatProjectsLimiter, authMiddleware.authenticate, xyneAIControllerV2.getChatProject);
router.patch('/v2/chat-projects/:projectId', chatProjectsLimiter, authMiddleware.authenticate, xyneAIControllerV2.updateChatProject);
router.delete('/v2/chat-projects/:projectId', chatProjectsLimiter, authMiddleware.authenticate, xyneAIControllerV2.deleteChatProject);

router.post(
  '/v2/design-shares',
  designSharesLimiter,
  authMiddleware.authenticate,
  xyneAIControllerV2.publishDesignShare
);
router.get(
  '/v2/design-shares/conversation/:convId',
  designSharesLimiter,
  authMiddleware.authenticate,
  xyneAIControllerV2.getDesignShare
);
router.delete(
  '/v2/design-shares/:shareId',
  designSharesLimiter,
  authMiddleware.authenticate,
  xyneAIControllerV2.revokeDesignShare
);

export default router;
