import { Router } from 'express';
import { invitationController } from '@/controllers/invitationController';

const router = Router();

// Verify, create, pending approvals, approve, reject and provision-org are typed routes
// (src/api/invitations).

// Unified accept — handles OAuth or email+password
router.post('/:id/accept', invitationController.acceptInvitation);

export default router;
