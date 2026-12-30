import type { RequestHandler } from 'express';
import { AccessType } from '@xyne/shared';
import { authMiddleware } from '@/auth/core/logins/auth';
import { authorize } from '@/middleware/authorize';

export const BACKFILL_ADMIN_RESOURCE = 'TICKET-MIGRATION';

export const backfillAdminAuth: RequestHandler[] = [
  authMiddleware.authenticate,
  authorize(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN),
];
