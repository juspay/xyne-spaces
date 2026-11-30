import { Router } from 'express';
import { ChannelController } from '../controllers/channelController';
import { userManagementController } from '../controllers/userManagementController';
import { uploadConfig } from '../middleware/upload';
import { validateZod } from '../middleware/validation';
import { AddGroupDmParticipantsSchema } from '../validators/channelValidator';

const router = Router();
const channelController = new ChannelController();

// Search, guests, affinity, calendar visibility and get-by-id are typed routes (src/api/users).
router.get('/', userManagementController.getAllUsers); // Get all users
router.get('/me/dms', channelController.getUserDMs); // Get all user's DM channels
router.post('/me/questionnaire', userManagementController.saveQuestionnaireResponse); // Save current user's questionnaire response
router.post('/me/picture', uploadConfig.single('picture'), userManagementController.uploadProfilePicture); // Upload profile picture
router.delete('/me/picture', userManagementController.removeProfilePicture); // Remove profile picture
router.get('/:id/picture', userManagementController.streamProfilePicture); // Stream user's profile picture

// Voice signature routes (for meeting/recording speaker identification)
router.post('/me/voice-signature', uploadConfig.single('audio'), userManagementController.uploadVoiceSignature); // Upload audio → extract & store embedding
router.delete('/me/voice-signature', userManagementController.deleteVoiceSignature);          // Remove signature


// DM Routes
router.post('/me/dms', channelController.createNewDM); // Create new DM (1-on-1 or group)
router.get('/me/dms/:channelId/history-preview', channelController.getDmHistoryPreview); // Preview history that would be shared
router.post('/me/dms/:channelId/add', validateZod(AddGroupDmParticipantsSchema), channelController.addGroupDmParticipants); // Add participants to DM/GROUP_DM

export default router;
