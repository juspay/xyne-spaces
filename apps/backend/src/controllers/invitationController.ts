/**
 * Invitation Controller: accepting an invitation (identity from the pending-auth cookie), as the
 * typed route api.invitations.accept. The other invitation routes are in src/api/invitations.
 */

import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { acceptInvitationInItsWorkspace } from '@/bypassAcl/invitationServices';

export class InvitationController {
  /**
   * POST /api/invitations/:id/accept
   * Accept an invitation — identity is taken from the oauth_token cookie
   * (set by OAuth handlers after login), NOT from a session JWT.
   */
  acceptInvitation = controller(api.invitations.accept, async (input) => await acceptInvitationInItsWorkspace(input));
}

export const invitationController = new InvitationController();
