import { Router} from 'express';
import { memoryController } from '@/controllers/memoryController';
import { authenticateUserOrApp } from '@/middleware/authenticateUserOrApp';

// Every /memory route is typed (src/api/memory, and Claw's src/api/memory/claw) except Claw's
// index below.
const router = Router();

/**
  * @route POST /api/memory/claw/index
  * @desc Index a new document in the memory schema
  * @access Private (user or installed app)
  * @body VespaMemoryDocument
  */
router.post('/claw/index', authenticateUserOrApp, memoryController.indexMemoryDocument);

// Disabled: session recording is not in use.
// router.post('/turn', authMiddleware.authenticate, memoryController.bufferSessionTurn);

export default router;
