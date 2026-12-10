import { Router, type NextFunction, type Request, type Response } from 'express';
import { WorkspaceRole } from '@xyne/shared';
import { userActivationController } from '@/controllers/userActivationController';
import { authMiddleware } from '@/middleware/auth';

const router = Router();

// Workspace admins and owners only, matching UsersACL: for anyone else the status update
// would match no rows and still look successful.
const requireWorkspaceAdmin = (req: Request, res: Response, next: NextFunction): void => {
  const role = req.user?.role;
  if (role !== WorkspaceRole.ADMIN && role !== WorkspaceRole.OWNER) {
    res.status(403).json({
      error: 'Forbidden',
      message: 'Only workspace admins and owners can activate or deactivate users',
    });
    return;
  }
  next();
};

/**
 * @route POST /api/user-activation
 * @desc Bulk update user status (activate/deactivate multiple users)
 * @access Workspace admin or owner
 *
 * Request Body:
 * {
 *   "userIds": ["user-id-1", "user-id-2", ...],
 *   "status": "ACTIVE" | "INACTIVE"
 * }
 *
 * Response:
 * {
 *   "success": true,
 *   "message": "Successfully updated 2 user(s) to INACTIVE",
 *   "successful": ["user-id-1", "user-id-2"],
 *   "failed": []
 * }
 */
router.post(
  '/',
  authMiddleware.authenticate,
  requireWorkspaceAdmin,
  userActivationController.bulkUpdateUserStatus
);

export default router;
