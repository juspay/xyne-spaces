import { Router } from 'express';
import { userManagementController } from '../controllers/userManagementController';
import { workspaceScopedRoute } from '@/database/tenant/context';

const router = Router();

// Note: Authentication and ACL middleware are applied at the app level
// These routes are protected and only accessible to admin users
// Basic user operations (list, search, get by ID) are now in /api/users without ACL
// User access, resources, permissions, group list/get/create and group permissions are typed
// routes (src/api/user-management); the workspace-scoped ones below are not yet.

// Update user status (activate/deactivate)
router.patch('/users/:id/status', workspaceScopedRoute, userManagementController.updateUserStatus);

// ==================== GROUP MANAGEMENT ROUTES ====================

// Update a user group
router.put('/groups/:id', workspaceScopedRoute, userManagementController.updateGroup);

// Delete a user group
router.delete('/groups/:id', workspaceScopedRoute, userManagementController.deleteGroup);

// Deactivate a user group (soft delete)
router.patch('/groups/:id/deactivate', workspaceScopedRoute, userManagementController.deactivateGroup);

// Reactivate a user group
router.patch('/groups/:id/reactivate', workspaceScopedRoute, userManagementController.reactivateGroup);

// Assign user to group
router.post('/groups/:groupId/users/:userId', workspaceScopedRoute, userManagementController.assignUserToGroup);

// Remove user from group (assigns to default group)
router.delete('/groups/:groupId/users/:userId', workspaceScopedRoute, userManagementController.removeUserFromGroup);

export default router;
