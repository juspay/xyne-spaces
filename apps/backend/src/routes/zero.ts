import { handleGetQueries, handleGetQueriesFallback, handlePush, handlePushFallback } from "@/controllers/zeroController";
import { authMiddleware } from "@/middleware/auth";
import { Router } from "express";

const router = Router();

router.post('/push', authMiddleware.authenticate, handlePush);
router.post('/query', authMiddleware.authenticate, handleGetQueries);

// Fallback endpoints
router.post('/query-fallback', authMiddleware.authenticate, handleGetQueriesFallback);
router.post('/push-fallback', authMiddleware.authenticate, handlePushFallback);

export default router;