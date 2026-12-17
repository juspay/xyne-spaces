/**
 * Microsoft Desk Auth Routes
 * OAuth connect/callback for Microsoft email channels (typed: integrations/routes/microsoft-desk-auth.ts before)
 */

import crypto from 'crypto';
import { WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import {
  microsoftDeskService,
  isReconnectChannelData,
  isWorkspaceChannelData,
  isDlMemberSyncChannelData,
  isChannelEmailWorkspaceData,
  MICROSOFT_OAUTH_SCOPES,
} from '../../services/microsoftDeskService';
import { decrypt, encrypt } from '../../services/encryptionService';
import { db } from '../../database/client';
import { emailFetchQueue } from '../../queues/emailFetchQueue';
import { logger } from '../../utils/logger';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import {
  appendQueryToReturnPath,
  buildReturnPathOrSupportPath,
  buildSupportPath,
  sanitizeReturnPath,
} from '@/integrations/routes/urlHelpers';
import { ContractError, type ControllerFn, controller, redirect } from '@/framework/api';
import { inWorkspace } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';


type ProviderPlatform = 'electron' | 'web';

type MicrosoftChannelConnectInitParams = {
  name: string;
  description?: string;
  visibility?: string;
  projectId: string;
  assigneeUserGroupId?: string;
  boardId?: string;
  userId: string;
  workspaceId: string;
  platform: ProviderPlatform;
};

class MicrosoftDeskRouteError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'MicrosoftDeskRouteError';
  }
}

function buildPostOAuthRedirect(
  frontendUrl: string,
  path: string,
  platform?: 'electron' | 'web',
): string {
  if (platform === 'electron') {
    return `${frontendUrl}/launch?path=${encodeURIComponent(path)}`;
  }
  return `${frontendUrl}${path}`;
}

function redirectError(
  frontendUrl: string,
  error: string,
  platform: 'electron' | 'web' | undefined,
  workspaceId?: string,
  channelId?: string,
) {
  const params = new URLSearchParams({ emailError: error });
  return redirect(
    buildPostOAuthRedirect(frontendUrl, buildSupportPath(workspaceId, channelId, params), platform),
  );
}

async function createMicrosoftChannelConnectAuthUrl(
  params: MicrosoftChannelConnectInitParams,
  req: UrlRequest,
): Promise<string> {
  const oauthClient = microsoftDeskService.getOAuthClient();
  if (!oauthClient) {
    throw new MicrosoftDeskRouteError('microsoft_not_configured', 500);
  }

  const project = await db.project.findUnique({ where: { id: params.projectId } });
  if (!project) {
    throw new MicrosoftDeskRouteError('project_not_found', 404);
  }

  const state = microsoftDeskService.generateState();
  await microsoftDeskService.storePendingChannel(state, {
    mode: 'create',
    name: params.name,
    description: params.description,
    visibility: params.visibility || 'public',
    projectId: params.projectId,
    userId: params.userId,
    workspaceId: params.workspaceId,
    assigneeUserGroupId: params.assigneeUserGroupId,
    boardId: params.boardId,
    platform: params.platform,
  });

  const redirectUri = `${getBackendUrl(req)}/api/integrations/microsoft/callback`;
  return oauthClient.authorizeURL({
    redirect_uri: redirectUri,
    scope: MICROSOFT_OAUTH_SCOPES,
    state,
    prompt: 'consent',
  } as Record<string, string | string[]>);
}

async function createMicrosoftWorkspaceConnectAuthUrl(
  userId: string,
  workspaceId: string,
  role: WorkspaceRole,
  platform: ProviderPlatform,
  req: UrlRequest,
): Promise<string> {
  if (role !== WorkspaceRole.OWNER && role !== WorkspaceRole.ADMIN) {
    throw new MicrosoftDeskRouteError('Workspace admin/owner role required to set up the desk email', 403);
  }

  const oauthClient = microsoftDeskService.getOAuthClient();
  if (!oauthClient) {
    throw new MicrosoftDeskRouteError('microsoft_not_configured', 500);
  }

  const existing = await db.externalSource.findFirst({ where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: 'microsoft' } });
  if (existing?.isActive) {
    throw new MicrosoftDeskRouteError('Workspace already has a shared desk email configured', 409);
  }

  const state = microsoftDeskService.generateState();
  await microsoftDeskService.storePendingChannel(state, {
    mode: 'workspace',
    userId,
    workspaceId,
    platform,
  });

  const redirectUri = `${getBackendUrl(req)}/api/integrations/microsoft/callback`;
  return oauthClient.authorizeURL({
    redirect_uri: redirectUri,
    scope: MICROSOFT_OAUTH_SCOPES,
    state,
    prompt: 'consent',
  } as Record<string, string | string[]>);
}

async function createMicrosoftChannelEmailWorkspaceAuthUrl(
  userId: string,
  workspaceId: string,
  role: WorkspaceRole,
  returnPath: string | undefined,
  platform: ProviderPlatform,
  req: UrlRequest,
): Promise<string> {
  if (role !== WorkspaceRole.OWNER && role !== WorkspaceRole.ADMIN) {
    throw new MicrosoftDeskRouteError('Workspace admin/owner role required to set up channel email', 403);
  }

  const oauthClient = microsoftDeskService.getOAuthClient();
  if (!oauthClient) {
    throw new MicrosoftDeskRouteError('microsoft_not_configured', 500);
  }

  const state = microsoftDeskService.generateState();
  await microsoftDeskService.storePendingChannel(state, {
    mode: 'channel-email-workspace',
    userId,
    workspaceId,
    returnPath,
    platform,
  });

  const redirectUri = `${getBackendUrl(req)}/api/integrations/microsoft/callback`;
  return oauthClient.authorizeURL({
    redirect_uri: redirectUri,
    scope: MICROSOFT_OAUTH_SCOPES,
    state,
    prompt: 'consent',
  } as Record<string, string | string[]>);
}

/**
 * POST /api/integrations/microsoft/connect/init
 * Returns the Microsoft OAuth URL without relying on the browser's Xyne session.
 */
export const connectInit = controller(api.integrations.microsoft.connectInit, async (input) => {
  const requestId = `MS_DESK_CONNECT_INIT_${Date.now()}`;
  const platform: ProviderPlatform = input.body.platform === 'electron' ? 'electron' : 'web';
  try {
    const { name, description, visibility, projectId, assigneeUserGroupId, boardId } = input.body;
    if (!name || !projectId) {
      throw new ContractError(400, { error: 'name and projectId are required' });
    }

    const authUrl = await createMicrosoftChannelConnectAuthUrl({
      name,
      description,
      visibility,
      projectId,
      assigneeUserGroupId,
      boardId,
      userId: input.user!.id,
      workspaceId: input.user!.workspaceId,
      platform,
    }, input);

    logger.info(`[${requestId}] Prepared Microsoft OAuth URL for email channel`);
    return { authUrl };
  } catch (error: any) {
    if (error instanceof ContractError) throw error;
    logger.error(`[${requestId}] Error initiating Microsoft email connect:`, error);
    if (error instanceof MicrosoftDeskRouteError) {
      throw new ContractError(error.status, { error: error.message });
    }
    throw new ContractError(400, { error: 'microsoft_connect_failed' });
  }
});

/**
 * GET /api/integrations/microsoft/connect
 * Initiates Microsoft OAuth flow for email channel creation
 */
export const connect = controller(api.integrations.microsoft.connect, async (input) => {
  const requestId = `MS_DESK_CONNECT_${Date.now()}`;
  const platform: ProviderPlatform =
    input.query.platform === 'electron' ? 'electron' : 'web';
  const workspaceId = input.user!.workspaceId;

  try {
    const { name, description, visibility, projectId, assigneeUserGroupId, boardId } = input.query;

    if (!name || !projectId) {
      return redirectError(getFrontendUrl(input), 'name and projectId are required', platform, workspaceId);
    }

    const authorizationUri = await createMicrosoftChannelConnectAuthUrl({
      name: name as string,
      description: description as string | undefined,
      visibility: visibility as string | undefined,
      projectId: projectId as string,
      assigneeUserGroupId: assigneeUserGroupId as string | undefined,
      boardId: boardId as string | undefined,
      userId: input.user!.id,
      workspaceId,
      platform,
    }, input);

    logger.info(`[${requestId}] Redirecting to Microsoft OAuth for email channel`);
    return redirect(authorizationUri);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`[${requestId}] Error initiating Microsoft email connect:`, error);
    if (error instanceof MicrosoftDeskRouteError) {
      if (error.message === 'microsoft_not_configured') {
        return redirectError(getFrontendUrl(input), error.message, platform, workspaceId);
      }
      throw new ContractError(error.status, { error: error.message });
    }
    return redirectError(getFrontendUrl(input), 'microsoft_connect_failed', platform, workspaceId);
  }
});

/**
 * POST /api/integrations/microsoft/connect/workspace/init
 * Returns the Microsoft OAuth URL for the workspace shared mailbox.
 */
export const connectWorkspaceInit = controller(api.integrations.microsoft.connectWorkspaceInit, async (input) => {
  const requestId = `MS_DESK_WS_CONNECT_INIT_${Date.now()}`;
  const platform: ProviderPlatform = input.body.platform === 'electron' ? 'electron' : 'web';
  try {
    const authUrl = await createMicrosoftWorkspaceConnectAuthUrl(
      input.user!.id,
      input.user!.workspaceId,
      input.user!.role as WorkspaceRole,
      platform,
      input,
    );
    logger.info(`[${requestId}] Prepared Microsoft OAuth URL for workspace shared mailbox`);
    return { authUrl };
  } catch (error: any) {
    if (error instanceof ContractError) throw error;
    logger.error(`[${requestId}] Error initiating Microsoft workspace connect:`, error);
    if (error instanceof MicrosoftDeskRouteError) {
      throw new ContractError(error.status, { error: error.message });
    }
    throw new ContractError(400, { error: 'microsoft_workspace_connect_failed' });
  }
});

/**
 * GET /api/integrations/microsoft/connect/workspace
 * Workspace-level OAuth: connects xyne.desk@<orgDomain> as the shared mailbox
 * that DL desks ride on. Admin/owner only. Creates no channel.
 */
export const connectWorkspace = controller(api.integrations.microsoft.connectWorkspace, async (input) => {
  const requestId = `MS_DESK_WS_CONNECT_${Date.now()}`;
  const platform: ProviderPlatform =
    input.query.platform === 'electron' ? 'electron' : 'web';
  const workspaceId = input.user!.workspaceId;

  try {
    const authorizationUri = await createMicrosoftWorkspaceConnectAuthUrl(
      input.user!.id,
      workspaceId,
      input.user!.role as WorkspaceRole,
      platform,
      input,
    );

    logger.info(`[${requestId}] Redirecting to Microsoft OAuth for workspace shared mailbox`, { workspaceId });
    return redirect(authorizationUri);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`[${requestId}] Error initiating Microsoft workspace connect:`, error);
    if (error instanceof MicrosoftDeskRouteError) {
      if (error.message === 'microsoft_not_configured') {
        return redirectError(getFrontendUrl(input), error.message, platform, workspaceId);
      }
      throw new ContractError(error.status, { error: error.message });
    }
    return redirectError(getFrontendUrl(input), 'microsoft_workspace_connect_failed', platform, workspaceId);
  }
});

export const connectChannelEmailWorkspaceInit = controller(api.integrations.microsoft.connectChannelEmailWorkspaceInit, async (input) => {
  const requestId = `MS_CHANNEL_EMAIL_WS_CONNECT_INIT_${Date.now()}`;
  const platform: ProviderPlatform = input.body.platform === 'electron' ? 'electron' : 'web';
  const returnPath = sanitizeReturnPath(input.body.returnPath);
  try {
    const authUrl = await createMicrosoftChannelEmailWorkspaceAuthUrl(
      input.user!.id,
      input.user!.workspaceId,
      input.user!.role as WorkspaceRole,
      returnPath,
      platform,
      input,
    );
    logger.info(`[${requestId}] Prepared Microsoft OAuth URL for channel-email workspace mailbox`);
    return { authUrl };
  } catch (error: any) {
    if (error instanceof ContractError) throw error;
    logger.error(`[${requestId}] Error initiating Microsoft channel-email workspace connect:`, error);
    if (error instanceof MicrosoftDeskRouteError) {
      throw new ContractError(error.status, { error: error.message });
    }
    throw new ContractError(400, { error: 'microsoft_channel_email_connect_failed' });
  }
});

export const connectChannelEmailWorkspace = controller(api.integrations.microsoft.connectChannelEmailWorkspace, async (input) => {
  const requestId = `MS_CHANNEL_EMAIL_WS_CONNECT_${Date.now()}`;
  const platform: ProviderPlatform =
    input.query.platform === 'electron' ? 'electron' : 'web';
  const workspaceId = input.user!.workspaceId;
  const returnPath = sanitizeReturnPath(input.query.returnPath);

  try {
    const authorizationUri = await createMicrosoftChannelEmailWorkspaceAuthUrl(
      input.user!.id,
      workspaceId,
      input.user!.role as WorkspaceRole,
      returnPath,
      platform,
      input,
    );

    logger.info(`[${requestId}] Redirecting to Microsoft OAuth for channel-email workspace mailbox`, { workspaceId });
    return redirect(authorizationUri);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`[${requestId}] Error initiating Microsoft channel-email workspace connect:`, error);
    if (error instanceof MicrosoftDeskRouteError) {
      if (error.message === 'microsoft_not_configured') {
        return redirectError(getFrontendUrl(input), error.message, platform, workspaceId);
      }
      throw new ContractError(error.status, { error: error.message });
    }
    const params = new URLSearchParams({
      emailError: 'microsoft_channel_email_connect_failed',
    });
    return redirect(buildPostOAuthRedirect(
        getFrontendUrl(input),
        buildReturnPathOrSupportPath(returnPath, workspaceId, undefined, params),
        platform,
      ));
  }
});

/**
 * GET /api/integrations/microsoft/callback
 * Handles Microsoft OAuth callback — creates channel + source + webhook
 */
const callbackInScope: ControllerFn<typeof api.integrations.microsoft.callback, Record<never, never>> = async (input) => {
  const requestId = `MS_DESK_CALLBACK_${Date.now()}`;
  const frontendUrl = getFrontendUrl(input);
  const { code, state, error } = input.query;
  const channelData = state
    ? await microsoftDeskService.getPendingChannel(state as string)
    : null;
  const platform: 'electron' | 'web' =
    channelData?.platform === 'electron' ? 'electron' : 'web';
  const channelHint = channelData && isReconnectChannelData(channelData)
    ? channelData.channelId
    : undefined;

  const stateWorkspaceId = channelData
    ? isReconnectChannelData(channelData)
      ? channelData.workspaceId
      : channelData.workspaceId
    : undefined;

  try {
    const oauthClient = microsoftDeskService.getOAuthClient();
    if (!oauthClient) {
      return redirectError(frontendUrl, 'microsoft_not_configured', platform, stateWorkspaceId, channelHint);
    }

    if (error) {
      logger.error(`[${requestId}] Microsoft OAuth error: ${error}`);
      return redirectError(frontendUrl, String(error), platform, stateWorkspaceId, channelHint);
    }

    if (!code || !state) {
      return redirectError(frontendUrl, 'missing_params', platform, stateWorkspaceId, channelHint);
    }

    if (!channelData) {
      logger.error(`[${requestId}] Pending channel data not found or expired`);
      return redirectError(frontendUrl, 'expired_state', platform);
    }

    const redirectUri = `${getBackendUrl(input)}/api/integrations/microsoft/callback`;
    let tokenResult;
    try {
      tokenResult = await oauthClient.getToken({
        code: code as string,
        redirect_uri: redirectUri,
        scope: MICROSOFT_OAUTH_SCOPES.join(' '),
      });
    } catch (err) {
      if (err instanceof ContractError) throw err;
      const oauthError = err as {
        message?: string;
        data?: {
          res?: { statusCode?: number };
          payload?: unknown;
        };
      };

      logger.error(`[${requestId}] Microsoft token exchange failed`, {
        errorMessage: oauthError.message ?? 'Unknown token exchange error',
        statusCode: oauthError.data?.res?.statusCode,
        payload: oauthError.data?.payload,
        redirectUri,
      });
      throw err;
    }

    const { token } = tokenResult;
    const accessToken = token.access_token as string;

    if (!accessToken) {
      logger.error(`[${requestId}] No access token received from Microsoft`);
      return redirectError(frontendUrl, 'no_access_token', platform, stateWorkspaceId, channelHint);
    }

    const email = await microsoftDeskService.resolveEmail(accessToken, token.id_token as string | undefined);
    if (!email) {
      logger.error(`[${requestId}] Could not determine email from Microsoft profile`);
      return redirectError(frontendUrl, 'no_email', platform, stateWorkspaceId, channelHint);
    }


    if (isReconnectChannelData(channelData)) {
      const expected = channelData.expectedEmail.toLowerCase();
      if (email.toLowerCase() !== expected) {
        logger.warn(`[${requestId}] Reconnect email mismatch: got ${email}, expected ${expected}`);
        const params = new URLSearchParams({
          emailError: `This desk is bound to ${expected}. Please sign in with that account.`,
        });
        return redirect(buildPostOAuthRedirect(
            frontendUrl,
            buildSupportPath(channelData.workspaceId, channelData.channelId, params),
            platform,
          ));
      }

      // This writes Graph credentials into the row it picks, so it must be a
      // Microsoft row — not an app-desk/slack/google source on the same channel.
      const source = await db.externalSource.findFirst({
        where: { channelId: channelData.channelId, sourceType: 'microsoft' },
        select: { id: true, name: true, credentials: true, isActive: true },
        orderBy: { createdAt: 'desc' },
      });
      if (!source) {
        logger.error(`[${requestId}] No ExternalSource found for reconnect`);
        const params = new URLSearchParams({ emailError: 'no_source' });
        return redirect(buildPostOAuthRedirect(
            frontendUrl,
            buildSupportPath(channelData.workspaceId, channelData.channelId, params),
            platform,
          ));
      }

      const expiresAt = token.expires_at
        ? new Date(token.expires_at as string).toISOString()
        : undefined;
      const existingCredentials = (() => {
        try {
          return source.credentials ? JSON.parse(decrypt(source.credentials)) as { clientState?: string } : {};
        } catch {
          return {};
        }
      })();
      const clientState = existingCredentials.clientState || crypto.randomBytes(16).toString('hex');
      const reconnectCreds = {
        accessToken,
        refreshToken: (token.refresh_token as string) ?? undefined,
        email,
        expiresAt,
        clientState,
      };
      await db.externalSource.update({
        where: { id: source.id },
        data: {
          credentials: encrypt(JSON.stringify(reconnectCreds)),
          isActive: true,
        },
      });

      try {
        const webhookUrl = `${getBackendUrl(input)}/api/external-source-sync/${source.name}/ingest`;
        await microsoftDeskService.registerGraphWebhook(
          accessToken,
          webhookUrl,
          clientState,
        );
      } catch (err) {
        if (err instanceof ContractError) throw err;
        logger.warn(`[${requestId}] Failed to re-register webhook on reconnect`, err);
        try {
          await db.externalSource.update({
            where: { id: source.id },
            data: {
              credentials: source.credentials,
              isActive: source.isActive,
            },
          });
        } catch (rollbackErr) {
          if (rollbackErr instanceof ContractError) throw rollbackErr;
          logger.error(`[${requestId}] Failed to roll back reconnect after webhook error`, rollbackErr);
        }
        throw new MicrosoftDeskRouteError('Reconnect failed, try again once', 502);
      }

      logger.info(`[${requestId}] Microsoft integration reconnected: ${channelData.channelId}`);
      const params = new URLSearchParams({
        emailReconnected: 'true',
        provider: 'microsoft',
      });
      return redirect(buildPostOAuthRedirect(
          frontendUrl,
          buildSupportPath(channelData.workspaceId, channelData.channelId, params),
          platform,
        ));
    }

    if (isWorkspaceChannelData(channelData)) {
      try {
        await microsoftDeskService.createWorkspaceSource(
          channelData,
          {
            accessToken,
            refreshToken: (token.refresh_token as string) ?? undefined,
            email,
            expiresAt: token.expires_at ? new Date(token.expires_at as string).toISOString() : undefined,
          },
          getBackendUrl(input),
        );
      } catch (err) {
        if (err instanceof ContractError) throw err;
        const errCode = (err as Error & { code?: string })?.code;
        if (errCode === 'WORKSPACE_MAILBOX_EXISTS') {
          return redirectError(frontendUrl, 'workspace_mailbox_already_exists', platform, channelData.workspaceId);
        }
        if (errCode === 'GMAIL_ALREADY_CONNECTED') {
          return redirectError(frontendUrl, 'microsoft_account_already_connected', platform, channelData.workspaceId);
        }
        throw err;
      }

      logger.info(`[${requestId}] Microsoft workspace shared mailbox connected`, {
        workspaceId: channelData.workspaceId,
        email,
      });

      const workspaceParams = new URLSearchParams({
        workspaceMailboxConnected: 'true',
        deskIntegrations: 'open',
        provider: 'microsoft',
        email,
      });
      return redirect(buildPostOAuthRedirect(
          frontendUrl,
          buildSupportPath(channelData.workspaceId, undefined, workspaceParams),
          platform,
        ));
    }

    if (isDlMemberSyncChannelData(channelData)) {
      const expiresAt = token.expires_at
        ? new Date(token.expires_at as string).toISOString()
        : undefined;

      const sanitizedEmail = email.replace(/[^a-zA-Z0-9._-]/g, '_');
      const sourceName = `microsoft-dl-sync--${sanitizedEmail}--${channelData.channelId.slice(0, 8)}`;
      const encryptedCredentials = encrypt(JSON.stringify({
        accessToken,
        refreshToken: (token.refresh_token as string) ?? undefined,
        email,
        expiresAt,
      }));

      const tempSource = await db.externalSource.upsert({
        where: { name: sourceName },
        update: {
          displayName: email,
          channelId: channelData.channelId,
          credentials: encryptedCredentials,
          isActive: true,
        },
        create: {
          name: sourceName,
          sourceType: 'microsoft',
          displayName: email,
          channelId: channelData.channelId,
          workspaceId: channelData.workspaceId,
          credentials: encryptedCredentials,
          isActive: true,
        },
      });

      if (!emailFetchQueue.isReady) await emailFetchQueue.initialize();
      await emailFetchQueue.getQueue().add('refetch', {
        sourceId: tempSource.id,
        channelId: channelData.channelId,
        requesterUserId: channelData.userId,
        workspaceId: channelData.workspaceId,
        startDate: channelData.startDate,
        endDate: channelData.endDate,
        targetChannelId: channelData.channelId,
        dlEmail: channelData.dlEmail,
        isDlMemberSync: true,
      });

      logger.info(`[${requestId}] DL member sync started`, {
        channelId: channelData.channelId,
        sourceId: tempSource.id,
        email,
      });

      const syncParams = new URLSearchParams({
        dlMemberSyncStarted: 'true',
        provider: 'microsoft',
      });
      return redirect(buildPostOAuthRedirect(
          frontendUrl,
          buildSupportPath(channelData.workspaceId, channelData.channelId, syncParams),
          platform,
        ));
    }

    if (isChannelEmailWorkspaceData(channelData)) {
      try {
        await microsoftDeskService.createChannelEmailWorkspaceSource(
          channelData,
          {
            accessToken,
            refreshToken: (token.refresh_token as string) ?? undefined,
            email,
            expiresAt: token.expires_at ? new Date(token.expires_at as string).toISOString() : undefined,
          },
          getBackendUrl(input),
        );
      } catch (err) {
        if (err instanceof ContractError) throw err;
        const errCode = (err as Error & { code?: string })?.code;
        if (errCode === 'CHANNEL_EMAIL_MAILBOX_EXISTS') {
          const params = new URLSearchParams({
            emailError: 'channel_email_mailbox_already_exists',
          });
          return redirect(buildPostOAuthRedirect(
              frontendUrl,
              buildReturnPathOrSupportPath(
                channelData.returnPath,
                channelData.workspaceId,
                undefined,
                params,
              ),
              platform,
            ));
        }
        if (errCode === 'CHANNEL_EMAIL_MAILBOX_CONNECTED_ELSEWHERE') {
          const params = new URLSearchParams({
            emailError: 'channel_email_mailbox_already_connected_elsewhere',
          });
          return redirect(buildPostOAuthRedirect(
              frontendUrl,
              buildReturnPathOrSupportPath(
                channelData.returnPath,
                channelData.workspaceId,
                undefined,
                params,
              ),
              platform,
            ));
        }
        throw err;
      }

      const params = new URLSearchParams({
        channelEmailMailboxConnected: 'true',
        provider: 'microsoft',
      });
      if (channelData.returnPath) {
        return redirect(buildPostOAuthRedirect(
            frontendUrl,
            appendQueryToReturnPath(channelData.returnPath, params),
            platform,
          ));
      }

      return redirect(buildPostOAuthRedirect(
          frontendUrl,
          buildSupportPath(channelData.workspaceId, undefined, params),
          platform,
        ));
    }

    const { channelId } = await microsoftDeskService.createChannelAndSource(channelData, {
      accessToken,
      refreshToken: (token.refresh_token as string) ?? undefined,
      email,
      expiresAt: token.expires_at ? new Date(token.expires_at as string).toISOString() : undefined,
    }, getBackendUrl(input));

    logger.info(`[${requestId}] Microsoft email channel created: ${channelId}`);

    const successParams = new URLSearchParams({
      emailConnected: 'true',
      provider: 'microsoft',
    });
    return redirect(buildPostOAuthRedirect(
        frontendUrl,
        buildSupportPath(channelData.workspaceId, channelId, successParams),
        platform,
      ));
  } catch (error) {
    if (error instanceof ContractError) throw error;
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error(`[${requestId}] Microsoft email callback error: ${errorMessage}`, error);

    const existingChannelId = (error as Error & { existingChannelId?: string })?.existingChannelId;
    return redirectError(frontendUrl, errorMessage, platform, stateWorkspaceId, existingChannelId ?? channelHint);
  }
};

/**
 * Runs the callback in the workspace, and as the user, that started it (both stored with the
 * pending channel; a reconnect without a workspace takes its channel's).
 */
export const callback = controller(api.integrations.microsoft.callback, async (input, reply) => {
  const pending = input.query.state ? await microsoftDeskService.peekPendingChannel(input.query.state as string) : null;
  const pendingFields = pending as { userId?: string; workspaceId?: string; channelId?: string } | null;
  const workspaceId =
    pendingFields?.workspaceId ??
    (pendingFields?.channelId
      ? await resolveWorkspaceIdFromModel(db, 'channel', { id: pendingFields.channelId }).catch(() => null)
      : null);
  return inWorkspace(
    ['ExternalSource', 'UserExternalToken', 'Channel', 'ChannelParticipant', 'User'],
    'microsoft integration oauth callback: connect the mailbox, in the workspace that started it',
    pendingFields?.userId && workspaceId ? { userId: pendingFields.userId, workspaceId } : null,
    async () => await callbackInScope(input, reply),
  );
});

