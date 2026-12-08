import { Router } from 'express';

// Every /memory route is typed (src/api/memory, and Claw's src/api/memory/claw).
const router = Router();

// Disabled: session recording is not in use.
// router.post('/turn', authMiddleware.authenticate, memoryController.bufferSessionTurn);

export default router;
