/**
 * Typed routes (integrations/routes/social-media/x.ts before): no req/res, same answers.
 *
 * X (Twitter) desk connection. Each tenant brings their own X developer app: they enter its four
 * keys, add our callback URL to the app, then authorize their brand accounts. The keys belong to the
 * desk: every account on it uses them, and they are changed for all of them at once (POST app-keys).
 * Keys are validated before the redirect and encrypted before they reach Redis or the database.
 */
import { ChannelType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { encrypt } from '@/services/encryptionService';
import { getBackendUrl, type UrlRequest } from '@/utils/publicUrls';
import { logger } from '@/utils/logger';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { XApiError, isXNetworkError, xApiClient } from '@/integrations/adapters/social-media/x/client';
import {
  XConnectError,
  buildXAuthorizeUrl,
  xAppCredentialsSchema,
  xConnectionService,
} from '@/integrations/adapters/social-media/x/connection';
import { xOAuthStateService, type XOAuthState } from '@/integrations/adapters/social-media/x/oauthStateService';
import {
  credentialsWithTokens,
  parseXAppCredentials,
  parseXCredentials,
  replaceXCredentials,
  updateXCredentials,
  withoutUserSecrets,
  xTokenService,
} from '@/integrations/adapters/social-media/x/tokenService';
import { XChatUnlockError, xchatService } from '@/integrations/adapters/social-media/x/xchat';
import { acquireLeadership, releaseLock } from '@/utils/distributedLock';
import type { XAppCredentials, XCredentials } from '@/integrations/adapters/social-media/x/types';
import { authorizeSocialMediaManager } from '@/integrations/routes/social-media/access';
import { oauthDeskStartSchema, parseOAuthPlatform, validateOAuthDeskSetup } from '@/integrations/routes/social-media/deskSetup';
import { z } from 'zod';
import { ContractError, controller } from '@/framework/api';
import { handleXOAuthCallbackInStateWorkspace } from '@/bypassAcl/apiRouteServices';


const TAG = '[XRoutes]';

/** The tenant must add this exact URL (no trailing slash) to their X app's callback URLs. */
const xCallbackUri = (req: UrlRequest) => `${getBackendUrl(req)}/api/integrations/social-media/x/oauth/callback`;

/** Validates the keys; throws the 400 (with a code) when X rejects them, or the 502 when X is unreachable. */
async function validateKeys(app: XAppCredentials): Promise<void> {
  try {
    await xConnectionService.validateAppKeys(app);
  } catch (error) {
    if (error instanceof XConnectError) {
      throw new ContractError(400, { error: error.message, code: error.code });
    }
    if (isXNetworkError(error)) {
      logger.error(`${TAG} X unreachable while validating app keys`, { host: error.host, reason: error.reason });
      throw new ContractError(502, { error: 'The server cannot reach X. Check its outbound access to api.x.com.', code: 'x_unreachable' });
    }
    throw error;
  }
}

async function startAuthorization(
  req: UrlRequest,
  app: XAppCredentials,
  state: Omit<XOAuthState, 'purpose' | 'codeVerifier' | 'createdAt' | 'encryptedApp' | 'redirectUri'>,
) {
  const redirectUri = xCallbackUri(req);
  const created = await xOAuthStateService.create({
    ...state,
    encryptedApp: encrypt(JSON.stringify(app)),
    redirectUri,
  });
  return {
    authorizationUrl: buildXAuthorizeUrl(app.clientId, redirectUri, created.state, created.codeChallenge),
    callbackUrl: redirectUri,
  };
}

/** Channel settings for add-account / reconnect; throws the 404. */
async function loadDeskSettings(channelId: string, workspaceId: string) {
  const [channel, pref] = await Promise.all([
    db.channel.findFirst({
      where: { id: channelId, workspaceId, type: ChannelType.SOCIAL_MEDIA },
      select: { id: true, name: true, projectId: true, visibility: true },
    }),
    db.emailChannelPreference.findUnique({ where: { channelId }, select: { boardId: true, assigneeUserGroupId: true } }),
  ]);
  if (!channel?.projectId) {
    throw new ContractError(404, { error: 'X desk configuration not found' });
  }
  return {
    channelName: channel.name,
    projectId: channel.projectId,
    boardId: pref?.boardId ?? undefined,
    assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
    visibility: channel.visibility === 'PRIVATE' ? ('PRIVATE' as const) : ('PUBLIC' as const),
  };
}

// GET /x/oauth/callback-url — shown in the connect form so the tenant can configure their app first.
export const xOAuthCallbackUrl = controller(api.integrations.socialMedia.xOAuthCallbackUrl, async (input) => {
  return { callbackUrl: xCallbackUri(input) };
});

// POST /x/oauth/start — new X desk.
const startSchema = oauthDeskStartSchema.extend({ app: xAppCredentialsSchema });
const startRefusal = () => new ContractError(400, { error: 'Desk name, project and all four X app keys are required' });
export const xOAuthStart = controller(api.integrations.socialMedia.xOAuthStart, { invalidRequest: startRefusal }, async (input) => {
  try {
    const parsed = startSchema.safeParse(input.body);
    if (!parsed.success) throw startRefusal();
    const setup = parsed.data;
    const workspaceId = input.user!.workspaceId!;
    await validateOAuthDeskSetup(setup, workspaceId);
    await validateKeys(setup.app);

    return await startAuthorization(input, setup.app, {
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
    logger.error(`${TAG} Failed to start X authorization`, { error });
    throw new ContractError(500, { error: 'Failed to start X authorization' });
  }
});

/** The desk's X app keys, or null when no account on it has any stored. */
async function loadDeskApp(channelId: string, workspaceId: string): Promise<XAppCredentials | null> {
  const sources = await db.externalSource.findMany({
    where: { channelId, workspaceId, sourceType: ExternalSourcePlatform.X },
    select: { credentials: true },
    orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
  });
  return sources.map((s) => parseXAppCredentials(s.credentials)?.app).find(Boolean) ?? null;
}

/**
 * POST /:channelId/x/app-keys — replaces the desk's X app keys, e.g. after they were regenerated in
 * the X Developer Console. They are saved on every account of this workspace that uses the app:
 * accounts of one app share a stream, so old keys on another desk would break this one too.
 * Connected accounts keep their login: it belongs to the app, not to its keys. Keys of a different
 * app need this desk's accounts disconnected first.
 */
const appKeysSchema = z.object({ app: xAppCredentialsSchema });
export const xAppKeys = controller(api.integrations.socialMedia.xAppKeys, async (input) => {
  try {
    const { channelId } = input.params;
    const workspaceId = input.user!.workspaceId!;
    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);
    const body = appKeysSchema.safeParse(input.body);
    if (!body.success) throw new ContractError(400, { error: 'All four X app keys are required' });
    const { app } = body.data;

    const all = (
      await db.externalSource.findMany({
        where: { workspaceId, sourceType: ExternalSourcePlatform.X },
        select: { id: true, channelId: true, isActive: true, credentials: true, externalIdentifier: true, displayName: true },
        orderBy: { createdAt: 'asc' },
      })
    ).map((source) => ({ ...source, stored: parseXAppCredentials(source.credentials) }));
    const desk = all.filter((s) => s.channelId === channelId);
    if (desk.length === 0) throw new ContractError(404, { error: 'X desk not found' });
    if (desk.some((s) => s.isActive && s.stored?.app.clientId !== app.clientId)) {
      throw new ContractError(409, {
        error: 'These keys belong to a different X app. Disconnect all accounts on this desk first.',
        code: 'x_different_app',
      });
    }
    const affected = all.filter((s) => s.channelId === channelId || s.stored?.app.clientId === app.clientId);
    const connected = affected.filter((s) => s.isActive);

    await validateKeys(app);
    if (connected.length > 0) {
      // The API key must be of the same app as the client id: the stream would otherwise read an
      // app that has none of our subscriptions, and simply stay silent.
      if (!(await hasSubscriptions(app, connected.map((s) => s.stored!.xUserId)))) {
        throw new ContractError(400, { error: 'The API key and the OAuth 2.0 client id are not from the same X app', code: 'x_keys_mismatch' });
      }
      const secret = await checkClientSecret(connected.map((s) => s.id), app);
      if (secret === 'rejected') {
        throw new ContractError(400, { error: 'X rejected the OAuth 2.0 client id and secret', code: 'x_invalid_client' });
      }
      if (secret === 'unknown') {
        throw new ContractError(409, {
          error: 'The client secret could not be checked: no connected account has a working X login',
          code: 'x_keys_unverified',
        });
      }
    }

    for (const source of affected) {
      // A different app (nothing is connected then): last chance to stop the old one delivering and
      // billing events, if that failed at the disconnect. Best effort.
      if (source.stored && source.stored.app.clientId !== app.clientId) {
        await xConnectionService.removeSubscriptions(source.stored);
      }
      await replaceXCredentials(source.id, (previous) => ({
        ...(previous ?? {
          xUserId: source.externalIdentifier ?? '',
          username: source.displayName,
          tokens: { accessToken: '', refreshToken: '', expiresAt: 0 },
        }),
        app,
      }));
    }
    logger.info(`${TAG} X app keys replaced`, { channelId, accounts: affected.length });
    return { message: 'X app keys updated' };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    if (isXNetworkError(error)) {
      throw new ContractError(502, { error: 'The server cannot reach X. Check its outbound access to api.x.com.', code: 'x_unreachable' });
    }
    logger.error(`${TAG} Failed to update X app keys`, { error: String(error) });
    throw new ContractError(500, { error: 'Failed to update X app keys' });
  }
});

/** Whether the app these keys open has a subscription for one of the accounts. */
async function hasSubscriptions(app: XAppCredentials, xUserIds: string[]): Promise<boolean> {
  const bearer = await xApiClient.getAppBearer(app);
  for (const xUserId of xUserIds) {
    if ((await xApiClient.listSubscriptions(bearer, xUserId)).length > 0) return true;
  }
  return false;
}

/**
 * The client secret can only be checked by using it, and a wrong one would disconnect every account
 * at its next token refresh. So refresh one account's token with the new keys (saving both), trying
 * the next account when one cannot tell: its own login may be dead.
 */
async function checkClientSecret(sourceIds: string[], app: XAppCredentials): Promise<'ok' | 'rejected' | 'unknown'> {
  for (const sourceId of sourceIds) {
    try {
      const saved = await updateXCredentials(sourceId, async (current) =>
        credentialsWithTokens({ ...current, app }, await xApiClient.refreshUserToken(app, current.tokens.refreshToken)),
      );
      if (saved) return 'ok';
    } catch (error) {
      if (!(error instanceof XApiError)) throw error;
      if (error.status === 401 || error.title === 'unauthorized_client' || error.title === 'invalid_client') return 'rejected';
      if (error.status !== 400) throw error; // X is down or limiting us: not an answer
    }
  }
  return 'unknown';
}

// POST /:channelId/x/add-account — another brand account on an existing X desk, with the desk's keys.
export const xAddAccount = controller(api.integrations.socialMedia.xAddAccount, async (input) => {
  try {
    const { channelId } = input.params;
    const workspaceId = input.user!.workspaceId!;
    const platform = parseOAuthPlatform(input.body);
    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);
    const app = await loadDeskApp(channelId, workspaceId);
    if (!app) {
      throw new ContractError(400, { error: 'Add the X app keys for this desk first', code: 'x_keys_required' });
    }
    await validateKeys(app);

    const settings = await loadDeskSettings(channelId, workspaceId);
    return await startAuthorization(input, app, {
      mode: 'add-account',
      userId: input.user!.id,
      workspaceId,
      channelId,
      platform,
      ...settings,
    });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to start X add-account`, { error });
    throw new ContractError(500, { error: 'Failed to start X authorization' });
  }
});

// POST /:channelId/x/:sourceId/reconnect — re-authorize one account, with the desk's keys.
export const xAccountReconnect = controller(api.integrations.socialMedia.xAccountReconnect, async (input) => {
  try {
    const { channelId, sourceId } = input.params;
    const workspaceId = input.user!.workspaceId!;
    const platform = parseOAuthPlatform(input.body);
    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);

    const source = await db.externalSource.findFirst({
      where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.X },
      select: { externalIdentifier: true },
    });
    if (!source?.externalIdentifier) {
      throw new ContractError(404, { error: 'X account not found' });
    }
    const app = await loadDeskApp(channelId, workspaceId);
    if (!app) {
      throw new ContractError(400, { error: 'Add the X app keys for this desk first', code: 'x_keys_required' });
    }
    await validateKeys(app);

    const settings = await loadDeskSettings(channelId, workspaceId);
    return await startAuthorization(input, app, {
      mode: 'reconnect',
      userId: input.user!.id,
      workspaceId,
      channelId,
      platform,
      sourceId,
      expectedXUserId: source.externalIdentifier,
      ...settings,
    });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to start X reconnect`, { error });
    throw new ContractError(500, { error: 'Failed to start X authorization' });
  }
});

// GET /x/oauth/callback — X redirects here after the brand account authorizes the tenant's app.
export const xOAuthCallback = controller(api.integrations.socialMedia.xOAuthCallback, async (input) => await handleXOAuthCallbackInStateWorkspace(input));

/**
 * Stops X delivery for a source, revokes and blanks its tokens and deletes its XChat keys (app keys
 * kept for reconnect). Under the credentials lock it only reads and blanks, which is quick; the X
 * calls run after the lock with what was read. Blanking first means no refresh can rotate the token
 * in between, so the revoked token is the current one. No-op if already torn down.
 */
export async function teardownXSource(sourceId: string): Promise<void> {
  const read: { creds?: XCredentials } = {};
  await updateXCredentials(sourceId, (current) => {
    read.creds = current;
    return withoutUserSecrets(current);
  });
  xchatService.forget(sourceId);
  if (read.creds) await xConnectionService.releaseAtX(read.creds);
}

// POST /:channelId/x/:sourceId/disconnect
export const xAccountDisconnect = controller(api.integrations.socialMedia.xAccountDisconnect, async (input) => {
  try {
    const { channelId, sourceId } = input.params;
    const workspaceId = input.user!.workspaceId!;
    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);

    const source = await db.externalSource.findFirst({
      where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.X },
      select: { id: true, credentials: true },
    });
    if (!source) {
      throw new ContractError(404, { error: 'X account not found' });
    }
    // Deactivate first so the stream worker stops ingesting even if X cleanup is slow or fails.
    await db.externalSource.update({ where: { id: sourceId }, data: { isActive: false } });
    await teardownXSource(sourceId);
    return { message: 'X account disconnected' };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to disconnect X account`, { error: String(error) });
    throw new ContractError(500, { error: 'Failed to disconnect X account' });
  }
});

/** An active X source of this desk; throws the 404. */
async function loadActiveXSource(channelId: string, sourceId: string, workspaceId: string) {
  const source = await db.externalSource.findFirst({
    where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.X, isActive: true },
    select: { id: true, credentials: true },
  });
  if (!source?.credentials) {
    throw new ContractError(404, { error: 'Connected X account not found' });
  }
  return source;
}

// GET /:channelId/x/accounts — per-account status for desk settings. Flags only: never key material.
export const xAccounts = controller(api.integrations.socialMedia.xAccounts, async (input) => {
  try {
    const { channelId } = input.params;
    const workspaceId = input.user!.workspaceId!;
    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);
    const sources = await db.externalSource.findMany({
      where: { channelId, workspaceId, sourceType: ExternalSourcePlatform.X },
      select: { id: true, isActive: true, credentials: true, lastSyncCursor: true },
      orderBy: { createdAt: 'asc' },
    });
    return {
      callbackUrl: xCallbackUri(input),
      accounts: sources.map((s) => {
        let xchatEnabled = false;
        try {
          xchatEnabled = s.isActive && !!(s.credentials && parseXCredentials(s.credentials).xchat?.keys);
        } catch {
          /* tokens blanked (disconnected) — XChat is necessarily off */
        }
        return { id: s.id, isActive: s.isActive, xchatEnabled, lastSyncedAt: s.lastSyncCursor };
      }),
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to load X accounts`, { error: String(error) });
    throw new ContractError(500, { error: 'Failed to load X accounts' });
  }
});

/**
 * POST /:channelId/x/:sourceId/xchat — enable reading encrypted XChat messages.
 *
 * The passcode is used once to unlock the account's keys from X's key backup and is then dropped;
 * only the exported keys are stored (encrypted). X allows a small number of wrong passcodes for
 * the account as a whole, so we never retry, never run two attempts at once, and report how many
 * attempts X says remain.
 */
export const xchatEnable = controller(
  api.integrations.socialMedia.xchatEnable,
  { invalidRequest: () => new ContractError(400, { error: 'XChat passcode is required' }) },
  async (input) => {
    const { channelId, sourceId } = input.params;
    const workspaceId = input.user!.workspaceId!;
    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);
    const source = await loadActiveXSource(channelId, sourceId, workspaceId);

    // Fails closed: if Redis is unavailable no attempt is made, so two can never race.
    const lock = await acquireLeadership(`lock:x-xchat-unlock:${sourceId}`, 60);
    if (!lock) {
      throw new ContractError(409, { error: 'An XChat setup for this account is already in progress' });
    }
    try {
      const creds = parseXCredentials(source.credentials);
      const keys = await xTokenService.withUserToken(source, (token) =>
        xchatService.unlockKeys(token, creds.xUserId, input.body.passcode),
      );
      // Merge only the keys into a fresh read under the credentials lock: a token refresh during the
      // unlock (seconds) rotated the stored tokens, and those must not be overwritten.
      const saved = await updateXCredentials(sourceId, (current) => ({ ...current, xchat: keys }));
      if (!saved) {
        throw new ContractError(409, { error: 'This X account was disconnected while XChat was being enabled' });
      }
      xchatService.forget(sourceId);
      logger.info(`${TAG} XChat enabled`, { sourceId });
      return { message: 'XChat enabled', xchatEnabled: true };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof XChatUnlockError) {
        const status = error.code === 'xchat_unlock_failed' ? 502 : 400;
        throw new ContractError(status, { error: error.message, code: error.code, guessesRemaining: error.guessesRemaining });
      }
      logger.error(`${TAG} Failed to enable XChat`, { sourceId, error: String(error) });
      throw new ContractError(500, { error: 'Failed to enable XChat' });
    } finally {
      await releaseLock(lock);
    }
  },
);

// POST /:channelId/x/:sourceId/xchat/disable — forget the stored XChat keys (POST: the production load
// balancer rejects DELETE).
export const xchatDisable = controller(api.integrations.socialMedia.xchatDisable, async (input) => {
  try {
    const { channelId, sourceId } = input.params;
    const workspaceId = input.user!.workspaceId!;
    await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);
    await loadActiveXSource(channelId, sourceId, workspaceId);
    // undefined is dropped by JSON; fresh read under the lock keeps any just-rotated tokens.
    await updateXCredentials(sourceId, (current) => ({ ...current, xchat: undefined }));
    xchatService.forget(sourceId);
    return { message: 'XChat disabled', xchatEnabled: false };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Failed to disable XChat`, { error: String(error) });
    throw new ContractError(500, { error: 'Failed to disable XChat' });
  }
});
