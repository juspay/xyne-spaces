import { controller } from '@/framework/api';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { AuthV2Controller } from '@/controllers/authV2Controller';
import { EmailAuthController } from '@/controllers/emailAuthController';
import { MicrosoftAuthController } from '@/controllers/microsoftAuthController';
import { DatabaseClient } from '@/database/client';
import { orgCreationEnabled, resourceAccess } from '@/framework/dashboardAccess';
import { channelService } from '@/services/channelService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/** The login controllers, one of each, shared by `/auth` and `/v2/auth` (routes/auth.ts and authV2.ts before). */
export const authV2Controller = new AuthV2Controller();
export const microsoftAuthController = new MicrosoftAuthController();
export const emailAuthController = new EmailAuthController();

/** Who may create a workspace (`canCreateWorkspace` before). */
export const canCreateWorkspace = resourceAccess('WORKSPACE', AccessType.WRITE);
/** Organization creation is switched on (`requireOrgCreationEnabled` before). */
export const orgCreationIsEnabled = orgCreationEnabled();

const prisma = DatabaseClient.getInstance();

/** The logged-in user, as `/me` and `/validate` answer it. */
function userOf(user: AuthenticatedUser) {
  return {
    id: user.id,
    googleId: user.googleId,
    email: user.email,
    name: user.name,
    workspaceId: user.workspaceId,
    role: user.role,
    orgRole: user.orgRole,
    memberId: user.memberId,
    authProvider: user.authProvider,
  };
}

/** GET /auth/me, /v2/auth/me (login). */
export const me = controller(api.auth.me, async ({ user }) => {
  return { success: true as const, user: userOf(user!) };
});

/** `authV2.me`: the same as `me`. */
export const meV2 = controller(api.authV2.me, (input, reply) => me.fn(input, reply));

/** GET /auth/validate (login): the session, with the caller's self-DM and the workspace's landing channel. */
export const validate = controller(api.auth.validate, async ({ user, cookies }) => {
  // [DEBUG] Log if there's a pending invitation cookie — if so, user is already logged in
  // but has an unprocessed invitation. This is the root cause of landing on wrong workspace.
  const pendingInvitation = cookies.pending_invitation_id;
  logger.info(`[DEBUG] [/validate] user=${user!.id} email=${user!.email} workspaceId=${user!.workspaceId ?? 'unknown'} pending_invitation_id=${pendingInvitation ?? 'NONE'}`);
  if (pendingInvitation) {
    logger.warn(`[DEBUG] [/validate] ⚠️ User already has a session but pending_invitation_id cookie exists (${pendingInvitation}). OAuth callback will be skipped — invitation will NOT be auto-accepted via callback flow.`);
  }
  const selfDmChannelId = await channelService.getSelfDmId(user!.id);
  const workspace = await prisma.workspace.findUnique({
    where: { id: user!.workspaceId },
    select: { landingChannelId: true },
  });
  return {
    success: true as const,
    user: userOf(user!),
    selfDmChannelId,
    landingChannelId: workspace?.landingChannelId ?? null,
    // The dashboard refreshes shortly before this so cookie-only loads (images, video, PDF) never 401.
    accessTokenExpiresAt: user!.tokenExpiresAt ?? null,
  };
});

/** GET /v2/auth/validate (login). */
export const validateV2 = controller(api.authV2.validate, async ({ user }) => {
  return { success: true as const, user: userOf(user!), accessTokenExpiresAt: user!.tokenExpiresAt ?? null };
});

/** GET /v2/auth/providers (public): which login providers this deployment offers. */
export const providers = controller(api.authV2.providers, async (_input) => {
  return {
    google: Boolean(config.email.clientId && config.email.clientSecret),
    microsoft: Boolean(config.microsoft.clientId && config.microsoft.clientSecret),
    email: true as const,
    orgCreationEnabled: config.enableOrgCreation,
  };
});
