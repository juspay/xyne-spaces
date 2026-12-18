/**
 * Microsoft Desk Auth Routes
 * OAuth connect/callback for Microsoft email channels (typed: integrations/routes/microsoft-desk-auth.ts before)
 */

import { WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import { microsoftDeskService, MICROSOFT_OAUTH_SCOPES } from '../../services/microsoftDeskService';
import { db } from '../../database/client';
import { logger } from '../../utils/logger';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { buildReturnPathOrSupportPath, buildSupportPath, sanitizeReturnPath } from '@/integrations/routes/urlHelpers';
import { ContractError, controller, redirect } from '@/framework/api';
import { handleMicrosoftDeskOAuthCallbackInPendingWorkspace } from '@/bypassAcl/apiRouteServices';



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
export const callback = controller(api.integrations.microsoft.callback, async (input) => await handleMicrosoftDeskOAuthCallbackInPendingWorkspace(input));
