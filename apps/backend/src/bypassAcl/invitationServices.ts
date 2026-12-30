import { UnreadableString } from '@xyne/spec';
import type { api } from '@xyne/spec';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { DatabaseClient, db } from '@/database/client';
import { ContractError, type HandlerInput, type RouteAnswer } from '@/framework/api';
import { PENDING_AUTH_COOKIE } from '@/auth/core/sessions/accessTokenService';
import { invitationService } from '@/services/invitationService';
import { EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE, isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { isOrganizationPolicyError } from '@/services/organizationDomainService';
import { logger } from '@/utils/logger';
import { verifyPendingAuthToken } from '@/auth/core/tokens/pendingAuthToken';

type NoChecks = Record<never, never>;

/**
 * Runs `fn` in the workspace of the invitation named by its link id (unique). The invitee has no
 * login yet, so the invitation is what says which workspace they are joining. One that is gone runs
 * unscoped: its lookup then fails and the route answers as before. Module-private.
 */
async function inInvitationWorkspace<T>(invitationId: string | undefined, fn: () => Promise<T>): Promise<T> {
  const workspaceId = invitationId
    ? await resolveWorkspaceIdFromModel(db, 'invitation', { invitationId }).catch(() => null)
    : null;
  if (!workspaceId) return fn();
  return asService(
    ['Invitation', 'User', 'OrgMember', 'Channel', 'ChannelParticipant', 'Project', 'Canvas'],
    'invitation: verify or accept one invitation, in its workspace',
    'invitation',
    workspaceId,
    fn,
  );
}

/**
 * Moved from api/invitations/invitations.controller.ts (verifyInvitation). The invitee has no login
 * yet, so the invitation names the workspace the lookups run in.
 */
export async function verifyInvitationInItsWorkspace(
  input: HandlerInput<typeof api.invitations.verify, NoChecks>,
): Promise<RouteAnswer<typeof api.invitations.verify>> {
  return inInvitationWorkspace<RouteAnswer<typeof api.invitations.verify>>(input.params.id, async () => {
  try {
    // By invitationId (the public token), not the internal id.
    const invitation = await invitationService.getInvitationByInvitationId(input.params.id);
    if (!invitation) throw new ContractError(404, { valid: false, error: 'Invitation not found' });
    if (invitation.acceptedAt) {
      throw new ContractError(410, { valid: false, error: 'Invitation has already been accepted', acceptedAt: invitation.acceptedAt });
    }
    if (invitation.expiredAt && new Date(invitation.expiredAt) < new Date()) {
      throw new ContractError(410, { valid: false, error: 'Invitation has expired', expiredAt: invitation.expiredAt });
    }

    let entityType: string | undefined;
    // A canvas title is sealed; channel and project names are boxed too so the one contract field
    // (unreadableString) carries every kind of entity title.
    let entityTitle: UnreadableString | null = null;
    if (invitation.entityType && invitation.entityId) {
      entityType = invitation.entityType;
      const prisma = DatabaseClient.getInstance();
      if (invitation.entityType === 'CANVAS') {
        entityTitle = (await prisma.canvas.findUnique({ where: { id: invitation.entityId }, select: { title: true } }))?.title ?? null;
      } else if (invitation.entityType === 'CHANNEL') {
        const name = (await prisma.channel.findUnique({ where: { id: invitation.entityId }, select: { name: true } }))?.name;
        entityTitle = name != null ? UnreadableString.make(name) : null;
      } else if (invitation.entityType === 'PROJECT') {
        const name = (await prisma.project.findUnique({ where: { id: invitation.entityId }, select: { name: true } }))?.name;
        entityTitle = name != null ? UnreadableString.make(name) : null;
      }
    }

    // Compared server-side, so the client never needs the invited address for its email-match guard.
    const pendingAuth = input.cookies[PENDING_AUTH_COOKIE];
    const sessionEmail = pendingAuth ? (verifyPendingAuthToken(pendingAuth)?.email ?? null) : null;
    const emailMatchesSession = sessionEmail ? sessionEmail.toLowerCase() === invitation.email.toLowerCase() : undefined;
    return {
      valid: true as const,
      invitation: {
        emailMatchesSession,
        role: invitation.role,
        workspaceName: invitation.workspace?.name,
        entityType,
        entityTitle,
        pendingApproval: invitation.isOrgApproved === false,
      },
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[InvitationController] Failed to verify invitation:', error);
    throw new ContractError(500, { error: 'Failed to verify invitation' });
  }
  });
}

/**
 * Moved from controllers/invitationController.ts (acceptInvitation). The invitee has no login
 * yet, so the invitation names the workspace the accept runs in.
 */
export async function acceptInvitationInItsWorkspace(
  input: HandlerInput<typeof api.invitations.accept, NoChecks>,
): Promise<RouteAnswer<typeof api.invitations.accept>> {
  return inInvitationWorkspace<RouteAnswer<typeof api.invitations.accept>>(input.params.id, async () => {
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
  });
}
