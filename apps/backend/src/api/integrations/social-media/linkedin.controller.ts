import { Prisma } from '@prisma/client';
import { ChannelType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { addLinkedInSourcesToChannelTx, createLinkedInDeskTx } from '@/bypassAcl/transactions/linkedinDesk';
import { encrypt } from '@/services/encryptionService';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { buildSupportPath, postOAuthRedirect } from '@/integrations/routes/urlHelpers';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import {
  buildLinkedInAuthorizationUrl,
  exchangeLinkedInCode,
  getLinkedInMember,
  LinkedInApiError,
  listLinkedInAdminOrganizations,
} from '@/integrations/adapters/social-media/linkedin/client';
import {
  linkedInOAuthStateService,
  type LinkedInOAuthState,
} from '@/integrations/adapters/social-media/linkedin/oauthStateService';
import type { LinkedInCredentials } from '@/integrations/adapters/social-media/linkedin/sourceRecords';
import { authorizeSocialMediaManager } from '@/integrations/routes/social-media/access';
import { oauthDeskStartSchema, parseOAuthPlatform, validateOAuthDeskSetup } from '@/integrations/routes/social-media/deskSetup';
import { ContractError, controller, redirect } from '@/framework/api';

const TAG = '[LinkedInRoutes]';

const NO_PAGES_ERROR =
  'linkedin_no_pages:This LinkedIn account is not an administrator of any LinkedIn Page, or the LinkedIn app lacks Community Management API access';

function callbackUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/integrations/social-media/linkedin/oauth/callback`;
}

function redirectToDesk(
  req: UrlRequest,
  state: Pick<LinkedInOAuthState, 'workspaceId' | 'channelId' | 'platform'> | undefined,
  outcome: { channelId?: string; error?: string } = {},
) {
  const query = new URLSearchParams(
    outcome.error
      ? { socialMediaError: outcome.error, socialMediaProvider: 'linkedin' }
      : { socialMediaOAuth: 'success', socialMediaProvider: 'linkedin' },
  );
  const path = buildSupportPath(state?.workspaceId, outcome.channelId ?? state?.channelId, query);
  return redirect(postOAuthRedirect(getFrontendUrl(req), path, state?.platform ?? 'web'));
}

/** Channel settings for an existing LinkedIn desk, reused as OAuth state for add-page / reconnect. */
async function existingDeskState(channelId: string, workspaceId: string) {
  const [channel, pref] = await Promise.all([
    db.channel.findFirst({
      where: { id: channelId, workspaceId, type: ChannelType.SOCIAL_MEDIA },
      select: { id: true, name: true, projectId: true, visibility: true },
    }),
    db.emailChannelPreference.findUnique({
      where: { channelId },
      select: { boardId: true, assigneeUserGroupId: true },
    }),
  ]);
  if (!channel?.projectId) return null;
  return {
    channelId,
    channelName: channel.name,
    projectId: channel.projectId,
    boardId: pref?.boardId ?? undefined,
    assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
    visibility: channel.visibility === 'PRIVATE' ? ('PRIVATE' as const) : ('PUBLIC' as const),
  };
}

/** Throws the 500 the start endpoints answer when the server has no LinkedIn app. */
function assertLinkedInConfigured() {
  if (!config.LINKEDIN_CLIENT_ID || !config.LINKEDIN_CLIENT_SECRET) {
    throw new ContractError(500, { error: 'Server misconfiguration: LinkedIn app credentials not set' });
  }
}

async function startAuthorization(req: UrlRequest, state: Omit<LinkedInOAuthState, 'purpose' | 'codeVerifier' | 'createdAt' | 'redirectUri'>) {
  const redirectUri = callbackUri(req);
  const created = await linkedInOAuthStateService.create({ ...state, redirectUri });
  return { authorizationUrl: buildLinkedInAuthorizationUrl({ state: created.state, redirectUri }) };
}

// POST /linkedin/oauth/start
export const linkedinOAuthStart = controller(api.integrations.socialMedia.linkedinOAuthStart, async (input) => {
  try {
    const parsed = oauthDeskStartSchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { error: 'Valid channel name and project are required' });
    }
    assertLinkedInConfigured();
    const workspaceId = input.user!.workspaceId!;
    const setup = parsed.data;
    await validateOAuthDeskSetup(setup, workspaceId);

    return await startAuthorization(input, {
      userId: input.user!.id,
      workspaceId,
      channelName: setup.name,
      projectId: setup.projectId,
      boardId: setup.boardId,
      assigneeUserGroupId: setup.assigneeUserGroupId,
      visibility: setup.visibility.toUpperCase() as 'PUBLIC' | 'PRIVATE',
      platform: setup.platform,
    });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to start LinkedIn OAuth`, { error });
    throw new ContractError(500, { error: 'Failed to start LinkedIn authorization' });
  }
});

// POST /:channelId/linkedin/add-page
// Connects further Pages to an existing LinkedIn desk; the callback creates only ExternalSource rows.
export const addLinkedInPage = controller(api.integrations.socialMedia.linkedinAddPage, async (input) => {
  try {
    const { channelId } = input.params;
    const userId = input.user!.id;
    const workspaceId = input.user!.workspaceId!;
    const platform = parseOAuthPlatform(input.body);
    assertLinkedInConfigured();

    await authorizeSocialMediaManager(channelId, userId, workspaceId);

    const desk = await existingDeskState(channelId, workspaceId);
    if (!desk) {
      throw new ContractError(404, { error: 'LinkedIn desk configuration not found' });
    }
    return await startAuthorization(input, { mode: 'add-page', userId, workspaceId, platform, ...desk });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to start LinkedIn add-page OAuth`, { error });
    throw new ContractError(500, { error: 'Failed to start LinkedIn authorization' });
  }
});

// POST /:channelId/linkedin/:sourceId/reconnect
export const reconnectLinkedInPage = controller(api.integrations.socialMedia.linkedinPageReconnect, async (input) => {
  try {
    const { channelId, sourceId } = input.params;
    const userId = input.user!.id;
    const workspaceId = input.user!.workspaceId!;
    const platform = parseOAuthPlatform(input.body);
    assertLinkedInConfigured();

    await authorizeSocialMediaManager(channelId, userId, workspaceId);

    const [desk, source] = await Promise.all([
      existingDeskState(channelId, workspaceId),
      db.externalSource.findFirst({
        where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.LINKEDIN },
        select: { externalIdentifier: true },
      }),
    ]);
    if (!desk || !source?.externalIdentifier) {
      throw new ContractError(404, { error: 'LinkedIn desk configuration not found' });
    }
    return await startAuthorization(input, {
      mode: 'reconnect',
      userId,
      workspaceId,
      platform,
      sourceId,
      // Lock reconnect to the originally-connected Page so another Page cannot overwrite it.
      expectedOrganizationUrn: source.externalIdentifier,
      ...desk,
    });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to start LinkedIn reconnect`, { error });
    throw new ContractError(500, { error: 'Failed to start LinkedIn reconnect' });
  }
});

// GET /linkedin/oauth/callback
export const linkedinOAuthCallback = controller(api.integrations.socialMedia.linkedinOAuthCallback, async (input) => {
  const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
  const code = typeof input.query.code === 'string' ? input.query.code : '';
  const errorParam = typeof input.query.error === 'string' ? input.query.error : '';

  const state = await linkedInOAuthStateService.consume(stateKey);
  if (!state) {
    return redirectToDesk(input, undefined, { error: 'linkedin_invalid_state' });
  }

  // CSRF guard: a session user completing the flow must be the one who started it.
  if (input.user && input.user.id !== state.userId) {
    logger.warn(`${TAG} OAuth callback rejected — session user doesn't match state initiator`);
    return redirectToDesk(input, state, { error: 'linkedin_auth_denied' });
  }

  if (errorParam || !code) {
    if (errorParam) logger.warn(`${TAG} LinkedIn authorization not completed`, { error: errorParam });
    return redirectToDesk(input, state, {
      error: errorParam.startsWith('user_cancelled') ? 'linkedin_auth_denied' : 'linkedin_connection_failed',
    });
  }

  try {
    const token = await exchangeLinkedInCode({ code, redirectUri: state.redirectUri });
    const [member, organizations] = await Promise.all([
      getLinkedInMember(token.access_token),
      listLinkedInAdminOrganizations(token.access_token).catch((error) => {
        // 403: the app lacks Community Management API scopes, which is the no-pages case.
        if (error instanceof LinkedInApiError && error.status === 403) return [];
        throw error;
      }),
    ]);
    if (organizations.length === 0) {
      return redirectToDesk(input, state, { error: NO_PAGES_ERROR });
    }

    // The state lives 10 minutes in Redis; the initiating user may have left the workspace since.
    const initiatingUser = await db.user.findFirst({
      where: { id: state.userId, workspaceId: state.workspaceId, leftAt: null },
      select: { id: true },
    });
    if (!initiatingUser) {
      return redirectToDesk(input, { ...state, channelId: undefined }, { error: 'linkedin_user_removed' });
    }

    const now = Date.now();
    const credentials: Omit<LinkedInCredentials, 'organizationUrn'> = {
      accessToken: token.access_token,
      expiresAt: now + token.expires_in * 1000,
      refreshToken: token.refresh_token,
      refreshTokenExpiresAt: token.refresh_token_expires_in ? now + token.refresh_token_expires_in * 1000 : undefined,
      scope: token.scope,
      memberUrn: member.urn,
    };

    if (state.mode === 'reconnect') {
      const organization = organizations.find((org) => org.urn === state.expectedOrganizationUrn);
      if (!organization) {
        const stored = await db.externalSource.findFirst({
          where: { id: state.sourceId, workspaceId: state.workspaceId },
          select: { displayName: true },
        });
        return redirectToDesk(input, state, {
          error: `linkedin_page_mismatch:${stored?.displayName ?? 'the original Page'}`,
        });
      }
      const updated = await db.externalSource.updateMany({
        where: {
          id: state.sourceId,
          channelId: state.channelId,
          workspaceId: state.workspaceId,
          sourceType: ExternalSourcePlatform.LINKEDIN,
        },
        data: {
          credentials: encrypt(JSON.stringify({ ...credentials, organizationUrn: organization.urn } satisfies LinkedInCredentials)),
          displayName: organization.name,
          isActive: true,
        },
      });
      // The source was deleted or moved to another desk while the user was logging in.
      if (updated.count === 0) {
        return redirectToDesk(input, state, { error: 'linkedin_connection_failed' });
      }
      return redirectToDesk(input, state);
    }

    // ExternalSource.name (`linkedin-{orgId}`) is globally unique, so a Page connected
    // anywhere — this desk, another desk, another workspace — is skipped.
    const alreadyConnected = await db.externalSource.findMany({
      where: {
        sourceType: ExternalSourcePlatform.LINKEDIN,
        externalIdentifier: { in: organizations.map((org) => org.urn) },
      },
      select: { externalIdentifier: true, displayName: true, isActive: true, workspaceId: true, channelId: true },
    });
    const connectedUrns = new Set(alreadyConnected.map((s) => s.externalIdentifier));
    const newOrganizations = organizations.filter((org) => !connectedUrns.has(org.urn));
    if (newOrganizations.length === 0) {
      // A disconnected Page keeps its row on the desk it was connected to, so it can only be
      // reconnected there. Name that desk — but only within this workspace.
      const disconnected = alreadyConnected.find((s) => !s.isActive && s.workspaceId === state.workspaceId && s.channelId);
      const desk = disconnected?.channelId
        ? await db.channel.findFirst({
            where: { id: disconnected.channelId, workspaceId: state.workspaceId },
            select: { name: true },
          })
        : null;
      return redirectToDesk(input, state, {
        error: desk
          ? `linkedin_page_disconnected:"${disconnected?.displayName}" is disconnected on the "${desk.name}" desk`
          : 'linkedin_page_already_connected',
      });
    }

    if (state.mode === 'add-page' && state.channelId) {
      await addLinkedInSourcesToChannelTx(
        state.channelId,
        state.workspaceId,
        state.userId,
        state.boardId,
        credentials,
        newOrganizations,
      );
      return redirectToDesk(input, state);
    }

    const result = await createLinkedInDeskTx(state, credentials, newOrganizations, new Date());
    return redirectToDesk(input, state, { channelId: result.channelId });
  } catch (error) {
    // Lost a race with another connect for the same Page. A P2002 on any other model
    // (e.g. the channel name was taken meanwhile) is a plain failure.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002' &&
      error.meta?.modelName === 'ExternalSource'
    ) {
      return redirectToDesk(input, state, { error: 'linkedin_page_already_connected' });
    }
    logger.error(`${TAG} LinkedIn OAuth callback failed`, { error });
    return redirectToDesk(input, state, { error: 'linkedin_connection_failed' });
  }
});

// POST /:channelId/linkedin/:sourceId/disconnect
export const disconnectLinkedInPage = controller(api.integrations.socialMedia.linkedinPageDisconnect, async (input) => {
  try {
    const { channelId, sourceId } = input.params;
    const workspaceId = input.user!.workspaceId!;

    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);

    const source = await db.externalSource.findFirst({
      where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.LINKEDIN },
      select: { id: true },
    });
    if (!source) {
      throw new ContractError(404, { error: 'LinkedIn Page not found' });
    }

    await db.externalSource.update({
      where: { id: sourceId },
      data: { isActive: false, credentials: '' },
    });
    return { message: 'LinkedIn Page disconnected' };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to disconnect LinkedIn Page`, {
      channelId: input.params.channelId,
      sourceId: input.params.sourceId,
      error,
    });
    throw new ContractError(500, { error: 'Failed to disconnect LinkedIn Page' });
  }
});
