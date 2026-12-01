import { Router } from 'express';
import { ChannelController } from '../controllers/channelController';
import { userManagementController } from '../controllers/userManagementController';
import { affinityController } from '../controllers/affinityController';

const router = Router();
const channelController = new ChannelController();

// User search and listing routes (no ACL required, just auth)
// Note: Specific routes must come before parameterized routes
// The questionnaire, profile picture, voice signature, DM history preview and DM add-people
// routes are typed routes (api.users, src/api/routes.ts), answered before this router.
router.get('/search', userManagementController.searchUsers); // Search users
router.get('/guests', userManagementController.getGuestUsers); // List workspace guest access grants
router.delete('/guests/:userId/access/:entityType/:entityId', userManagementController.revokeGuestAccess); // Revoke one guest entity grant
router.get('/me/affinity', affinityController.getAffinity); // Get personalization weights
router.get('/me/dms', channelController.getUserDMs); // Get all user's DM channels
router.patch('/me/calendar-visibility', userManagementController.updateCalendarVisibility); // Update calendar visibility

router.get('/', userManagementController.getAllUsers); // Get all users (must come before /:id)
router.get('/:id', userManagementController.getUserById); // Get user by ID

// DM Routes
router.post('/me/dms', channelController.createNewDM); // Create new DM (1-on-1 or group)

export default router;
