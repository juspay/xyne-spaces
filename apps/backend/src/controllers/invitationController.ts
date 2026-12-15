/**
 * Invitation Controller: accepting an invitation (identity from the pending-auth cookie), as the
 * typed route api.invitations.accept. The other invitation routes are in src/api/invitations.
 */

import { verifyPendingAuthToken } from '@/utils/pendingAuthToken';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { invitationService } from '@/services/invitationService';
import { logger } from '@/utils/logger';
import { EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE, isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { isOrganizationPolicyError } from '@/services/organizationDomainService';
import { PENDING_AUTH_COOKIE } from '@/services/accessTokenService';
import { inInvitationWorkspace } from '@/api/invitations/invitations.controller';

export class InvitationController {
  /**
   * POST /api/invitations/:id/accept
   * Accept an invitation — identity is taken from the oauth_token cookie
   * (set by OAuth handlers after login), NOT from a session JWT.
   */
  acceptInvitation = controller(api.invitations.accept, async (input) => await inInvitationWorkspace(input.params.id, async () => {
    try {
      const { id } = input.params;

      if (!id) {
        throw new ContractError(400, { error: 'Invitation ID is required' });
      }

      // Read identity from the httpOnly xyne_pending_auth cookie.
      // Supports both signed-JWT (new email/OAuth flows) and legacy JSON shapes.
      const pendingAuthRaw = input.cookies[PENDING_AUTH_COOKIE];
      if (!pendingAuthRaw) {
        throw new ContractError(401, { error: 'Not authenticated. Please login first.' });
      }

      let oauthUser: { email: string; googleId?: string; providerUserId?: string; name: string; picture?: string };
      let provider: string;

      try {
        const decoded = verifyPendingAuthToken(pendingAuthRaw);
        if (!decoded?.email) throw new Error('Invalid JWT payload');


        oauthUser = {
          email: decoded.email,
          name: decoded.name || '',
          googleId: decoded.googleId,
          providerUserId: decoded.providerUserId,
          picture: decoded.picture || '',
        };
        provider = decoded.provider || 'GOOGLE';
      } catch {
        throw new ContractError(401, { error: 'Invalid authentication session. Please login again.' });
      }

      if (!isEmailDomainAllowed(oauthUser.email)) {
        throw new ContractError(403, { error: EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE });
      }

      // Support both Google (googleId), Microsoft and Email (providerUserId)
      const providerUserId = oauthUser.googleId || oauthUser.providerUserId;
      if (!providerUserId) {
        throw new ContractError(401, { error: 'Invalid user data. Please login again.' });
      }

      // Normalize auth provider
      const normalizedProvider = provider?.toUpperCase();
      const authProvider = normalizedProvider === 'MICROSOFT'
        ? 'MICROSOFT'
        : normalizedProvider === 'EMAIL'
          ? 'EMAIL'
          : 'GOOGLE';

      // Fetch invitation to verify email before accepting
      const invitation = await invitationService.getInvitationByInvitationId(id);
      if (!invitation) {
        throw new ContractError(404, { error: 'Invitation not found' });
      }

      if (invitation.email.toLowerCase() !== oauthUser.email.toLowerCase()) {
        // Do not echo the invited address: the caller only holds the link token.
        throw new ContractError(403, {
          error: `This invitation was sent to a different email address. You are logged in as ${oauthUser.email}.`,
        });
      }

      const { redirectPath } = await invitationService.acceptInvitation({
        invitationId: id,
        userData: {
          id: providerUserId,
          email: oauthUser.email,
          name: oauthUser.name,
          providerUserId: providerUserId,
          authProvider: authProvider,
        },
      });

      return {
        success: true as const,
        workspaceId: invitation.workspaceId,
        email: oauthUser.email,
        name: oauthUser.name,
        picture: oauthUser.picture ?? '',
        redirectPath,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[InvitationController] Failed to accept invitation:', error);

      if (isOrganizationPolicyError(error)) {
        throw new ContractError(error.statusCode, {
          error: error.message,
          code: error.code,
        });
      }

      if (error instanceof Error) {
        throw new ContractError(400, { error: error.message });
      }

      throw new ContractError(500, { error: 'Failed to accept invitation' });
    }
  }));
}

export const invitationController = new InvitationController();
