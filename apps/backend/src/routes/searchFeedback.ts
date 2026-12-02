import express from 'express';
import { searchFeedbackController } from '@/controllers/searchFeedbackController';
import { searchFeedbackLimiter } from '@/middleware/rateLimiters';

const router = express.Router();

/**
 * @route POST /api/search-feedback
 * @desc Post search feedback from Cmd+K or the search results page
 * @access Private (requires authentication)
 */
router.post(
  '/',
  searchFeedbackLimiter,
  searchFeedbackController.submit.bind(searchFeedbackController)
);

// GET /api/search-feedback/target is a typed route (src/api/search-feedback).

export default router;
