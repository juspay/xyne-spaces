import { Router } from 'express';
import { userManagementController } from '../controllers/userManagementController';

const router = Router();

// Note: Authentication and ACL middleware are applied at the app level
// These routes are protected and only accessible to admin users
// Basic user operations (list, search, get by ID) are now in /api/users without ACL
// A user's status, and updating, deleting, (de/re)activating a group and its members, are typed
// routes (api.userManagement, src/api/routes.ts), answered before this router.

// Get user access permissions
router.get('/users/:id/access', userManagementController.getUserAccess);

// Update user access permissions
router.put('/users/:id/access', userManagementController.updateUserAccess);

// Get all resources
router.get('/resources', userManagementController.getAllResources);

// Get current user's permissions
router.get('/permissions', userManagementController.getCurrentUserPermissions);

// ==================== GROUP MANAGEMENT ROUTES ====================

// Get all user groups
router.get('/groups', userManagementController.getAllGroups);

// Get group details by ID
router.get('/groups/:id', userManagementController.getGroupById);

// Create a new user group
router.post('/groups', userManagementController.createGroup);

// ==================== GROUP PERMISSION MANAGEMENT ROUTES ====================

// Get group permissions
router.get('/groups/:id/permissions', userManagementController.getGroupPermissions);

// Update group permissions
router.put('/groups/:id/permissions', userManagementController.updateGroupPermissions);

export default router;
