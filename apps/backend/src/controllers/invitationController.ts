/**
 * Invitation Controller: accepting an invitation (identity from the pending-auth cookie). The
 * other invitation routes are typed (src/api/invitations).
 */

import { verifyPendingAuthToken } from '@/utils/pendingAuthToken';
import { Request, Response } from 'express';
import { invitationService } from '@/services/invitationService';
import { logger } from '@/utils/logger';
import { EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE, isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { isOrganizationPolicyError } from '@/services/organizationDomainService';
import { PENDING_AUTH_COOKIE } from '@/services/accessTokenService';

export class InvitationController {
  /**
   * POST /api/invitations/:id/accept
   * Accept an invitation — identity is taken from the oauth_token cookie
   * (set by OAuth handlers after login), NOT from a session JWT.
   */
  acceptInvitation = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      if (!id) {
        res.status(400).json({ error: 'Invitation ID is required' });
        return;
      }

      // Read identity from the httpOnly xyne_pending_auth cookie.
      // Supports both signed-JWT (new email/OAuth flows) and legacy JSON shapes.
      const pendingAuthRaw = req.cookies?.[PENDING_AUTH_COOKIE] as string | undefined;
      if (!pendingAuthRaw) {
        res.status(401).json({ error: 'Not authenticated. Please login first.' });
        return;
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
        res.status(401).json({ error: 'Invalid authentication session. Please login again.' });
        return;
      }

      if (!isEmailDomainAllowed(oauthUser.email)) {
        res.status(403).json({ error: EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE });
        return;
      }

      // Support both Google (googleId), Microsoft and Email (providerUserId)
      const providerUserId = oauthUser.googleId || oauthUser.providerUserId;
      if (!providerUserId) {
        res.status(401).json({ error: 'Invalid user data. Please login again.' });
        return;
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
        res.status(404).json({ error: 'Invitation not found' });
        return;
      }

      if (invitation.email.toLowerCase() !== oauthUser.email.toLowerCase()) {
        // Do not echo the invited address: the caller only holds the link token.
        res.status(403).json({
          error: `This invitation was sent to a different email address. You are logged in as ${oauthUser.email}.`,
        });
        return;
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

      res.status(200).json({
        success: true,
        workspaceId: invitation.workspaceId,
        email: oauthUser.email,
        name: oauthUser.name,
        picture: oauthUser.picture ?? '',
        redirectPath,
      });
    } catch (error) {
      logger.error('[InvitationController] Failed to accept invitation:', error);

      if (isOrganizationPolicyError(error)) {
        res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
        });
        return;
      }

      if (error instanceof Error) {
        res.status(400).json({ error: error.message });
        return;
      }

      res.status(500).json({ error: 'Failed to accept invitation' });
    }
  };
}

export const invitationController = new InvitationController();
