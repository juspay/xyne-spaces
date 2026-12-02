import { Router } from 'express';
import { authMiddleware } from '../middleware/auth';
import { regenerate } from '../controllers/dailyBriefController';

const router = Router();

// The briefs (latest, history, dates, by-date), the switch beacon, config and settings are typed
// routes (src/api/daily-brief). Regenerating streams progress (SSE), so it stays here.
router.post('/regenerate', authMiddleware.authenticate, regenerate);

export default router;
