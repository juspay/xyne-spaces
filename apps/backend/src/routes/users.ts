import { Router } from 'express';
import { ChannelController } from '../controllers/channelController';
import { userManagementController } from '../controllers/userManagementController';

const router = Router();
const channelController = new ChannelController();

// User search and listing routes (no ACL required, just auth)
// Note: Specific routes must come before parameterized routes
// Search, guests, affinity, calendar visibility, get-by-id, the questionnaire, profile picture,
// voice signature, DM history preview and DM add-people are typed routes (api.users,
// src/api/routes.ts), answered before this router.
router.get('/me/dms', channelController.getUserDMs); // Get all user's DM channels

router.get('/', userManagementController.getAllUsers); // Get all users (must come before /:id)

// DM Routes
router.post('/me/dms', channelController.createNewDM); // Create new DM (1-on-1 or group)

export default router;
