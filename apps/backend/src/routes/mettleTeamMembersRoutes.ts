import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { mettleTeamMembersController } from '@/controllers/mettleTeamMembersController';

const router = Router();

/**
 * Mettle Team Members Routes
 * These routes fetch team member information from the external Mettle API
 */

// GET /api/mettle/team-members?teamId=data-engineering
router.get('/', trackHttpHandler(mettleTeamMembersController.getTeamMembers));

export default router;
