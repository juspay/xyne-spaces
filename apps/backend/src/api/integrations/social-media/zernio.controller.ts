/**
 * Facebook Page / Instagram account connect through Zernio (Zernio's approved Meta app), used
 * while META_CONNECT_PROVIDER=zernio. The desk's existing Connect / Add / Reconnect buttons call
 * the Facebook and Instagram start routes, which hand off to startZernioConnect; Zernio then
 * sends the browser back to zernioConnectCallback. The resulting sources are ordinary
 * facebook/instagram sources named `zernio-{accountId}`.
 */
import { Prisma } from '@prisma/client';
import { api } from '@xyne/shared';
import { db } from '@/database/client';
import { createMetaDeskTx, addMetaSourcesToChannelTx, type MetaDeskSource } from '@/bypassAcl/transactions/metaDesk';
import { encrypt } from '@/services/encryptionService';
import { config } from '@/config/env';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { logger } from '@/utils/logger';
import { buildSupportPath, postOAuthRedirect } from '@/integrations/routes/urlHelpers';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import {
  zernioAccountProfileId,
  zernioClient,
  zernioPlatformId,
  type ZernioAccount,
} from '@/integrations/adapters/social-media/zernio/client';
import { zernioSourceName } from '@/integrations/adapters/social-media/zernio/flow';
import {
  zernioConnectStateService,
  type ZernioConnectState,
} from '@/integrations/adapters/social-media/zernio/oauthStateService';
import type { ZernioCredentials } from '@/integrations/adapters/social-media/zernio/types';
import { controller, redirect } from '@/framework/api';

const TAG = '[ZernioConnect]';

export const isZernioConnectEnabled = (): boolean => config.META_CONNECT_PROVIDER === 'zernio';

type ConnectInput = Omit<ZernioConnectState, 'purpose' | 'codeVerifier' | 'createdAt' | 'profileId'>;

/** Returns the URL to send the browser to. Called by the Facebook/Instagram start routes. */
export async function startZernioConnect(req: UrlRequest, input: ConnectInput): Promise<string> {
  const workspace = await db.workspace.findUnique({
    where: { id: input.workspaceId },
    select: { name: true },
  });
  // Profile names must be unique in the Zernio team; the id keeps them so across workspaces.
  const profile = await zernioClient.ensureProfile(
    input.workspaceId,
    `${workspace?.name ?? 'Workspace'} (${input.workspaceId})`,
  );
  const { state } = await zernioConnectStateService.create({ ...input, profileId: profile._id });

  let reconnectAccountId: string | undefined;
  if (input.mode === 'reconnect' && input.sourceId) {
    const source = await db.externalSource.findFirst({
      where: { id: input.sourceId, workspaceId: input.workspaceId },
      select: { name: true },
    });
    if (source?.name.startsWith('zernio-')) reconnectAccountId = source.name.slice('zernio-'.length);
  }

  const redirectUrl = `${getBackendUrl(req)}/api/integrations/social-media/zernio/callback?${new URLSearchParams({ state })}`;
  return zernioClient.getConnectUrl({
    platform: input.provider,
    profileId: profile._id,
    redirectUrl,
    reconnectAccountId,
  });
}

function redirectToDesk(
  req: UrlRequest,
  state: Pick<ZernioConnectState, 'workspaceId' | 'channelId' | 'platform' | 'provider'> | undefined,
  outcome: { channelId?: string; error?: string } = {},
) {
  // Same params and error codes the Facebook/Instagram callbacks use, so the desk shows the
  // same messages.
  const provider = state?.provider ?? 'facebook';
  const query = new URLSearchParams(
    outcome.error
      ? { socialMediaError: outcome.error, socialMediaProvider: provider }
      : { socialMediaOAuth: 'success', socialMediaProvider: provider },
  );
  const path = buildSupportPath(state?.workspaceId, outcome.channelId ?? state?.channelId, query);
  return redirect(postOAuthRedirect(getFrontendUrl(req), path, state?.platform ?? 'web'));
}

function errorCode(provider: 'facebook' | 'instagram', kind: 'denied' | 'failed' | 'already' | 'no_pages'): string {
  if (provider === 'facebook') {
    return {
      denied: 'facebook_auth_denied',
      failed: 'facebook_connection_failed',
      already: 'facebook_page_already_connected',
      no_pages: 'facebook_no_pages',
    }[kind];
  }
  return {
    denied: 'instagram_auth_denied',
    failed: 'instagram_connection_failed',
    already: 'instagram_account_already_connected',
    no_pages: 'instagram_connection_failed',
  }[kind];
}

function toDeskSource(account: ZernioAccount, profileId: string, platformId: string): MetaDeskSource {
  const platform = account.platform as 'facebook' | 'instagram';
  const displayName =
    platform === 'facebook'
      ? (account.metadata?.selectedPageName ?? account.displayName ?? account.username ?? platformId)
      : (account.username ?? account.displayName ?? platformId);
  const credentials: ZernioCredentials = {
    provider: 'zernio',
    accountId: account._id,
    profileId,
    platform,
    platformUserId: platformId,
    ...(account.username && { username: account.username }),
  };
  return {
    name: zernioSourceName(account._id),
    displayName,
    externalIdentifier: platformId,
    encryptedCredentials: encrypt(JSON.stringify(credentials)),
  };
}

// GET /zernio/callback
export const zernioConnectCallback = controller(api.integrations.socialMedia.zernioConnectCallback, async (input) => {
  const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
  const state = stateKey ? await zernioConnectStateService.consume(stateKey) : null;
  if (!state) {
    return redirectToDesk(input, undefined, { error: 'facebook_connection_failed' });
  }
  const { provider } = state;

  // CSRF guard: a session user completing the flow must be the one who started it.
  if (input.user && input.user.id !== state.userId) {
    logger.warn(`${TAG} Callback rejected — session user doesn't match state initiator`);
    return redirectToDesk(input, state, { error: errorCode(provider, 'denied') });
  }

  const zernioError = input.query.error;
  if (zernioError) {
    logger.warn(`${TAG} Zernio connect returned an error`, { error: zernioError, message: input.query.error_message });
    const kind =
      zernioError === 'oauth_denied' || zernioError === 'access_denied'
        ? 'denied'
        : zernioError === 'no_facebook_pages'
          ? 'no_pages'
          : 'failed';
    return redirectToDesk(input, state, { error: errorCode(provider, kind) });
  }

  const accountId = input.query.accountId;
  if (!accountId) {
    return redirectToDesk(input, state, { error: errorCode(provider, 'failed') });
  }

  try {
    // The query string came through the browser: trust only what Zernio returns for this id.
    const account = await zernioClient.getAccount(accountId);
    const platformId = zernioPlatformId(account);
    if (
      account.platform !== provider ||
      zernioAccountProfileId(account) !== state.profileId ||
      !platformId
    ) {
      logger.warn(`${TAG} Account does not match the connect that was started`, {
        accountId,
        platform: account.platform,
        expectedPlatform: provider,
      });
      return redirectToDesk(input, state, { error: errorCode(provider, 'failed') });
    }

    const initiatingUser = await db.user.findFirst({
      where: { id: state.userId, workspaceId: state.workspaceId, leftAt: null },
      select: { id: true },
    });
    if (!initiatingUser) {
      return redirectToDesk(input, { ...state, channelId: undefined }, { error: errorCode(provider, 'failed') });
    }

    const deskSource = toDeskSource(account, state.profileId, platformId);
    const sourceType = provider === 'facebook' ? ExternalSourcePlatform.FACEBOOK : ExternalSourcePlatform.INSTAGRAM;

    if (state.mode === 'reconnect') {
      if (platformId !== state.expectedPlatformId) {
        const stored = await db.externalSource.findFirst({
          where: { id: state.sourceId, workspaceId: state.workspaceId },
          select: { displayName: true },
        });
        const label = stored?.displayName ?? (provider === 'facebook' ? 'the original Page' : 'the original account');
        return redirectToDesk(input, state, {
          error: provider === 'facebook' ? `facebook_page_mismatch:${label}` : `instagram_account_mismatch:${label}`,
        });
      }
      // Also moves a source connected directly with Meta over to Zernio (its name changes).
      const updated = await db.externalSource.updateMany({
        where: { id: state.sourceId, channelId: state.channelId, workspaceId: state.workspaceId, sourceType },
        data: {
          name: deskSource.name,
          credentials: deskSource.encryptedCredentials,
          displayName: deskSource.displayName,
          isActive: true,
        },
      });
      if (updated.count === 0) return redirectToDesk(input, state, { error: errorCode(provider, 'failed') });
      return redirectToDesk(input, state);
    }

    // One account must feed one desk, however it was connected (Meta directly or Zernio).
    const existing = await db.externalSource.findFirst({
      where: { OR: [{ sourceType, externalIdentifier: platformId }, { name: deskSource.name }] },
      select: { id: true },
    });
    if (existing) return redirectToDesk(input, state, { error: errorCode(provider, 'already') });

    if (state.mode === 'add' && state.channelId) {
      await addMetaSourcesToChannelTx(state.channelId, state.workspaceId, state.userId, state.boardId, sourceType, [deskSource]);
      return redirectToDesk(input, state);
    }
    const result = await createMetaDeskTx(state, sourceType, [deskSource], new Date());
    return redirectToDesk(input, state, { channelId: result.channelId });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002' &&
      error.meta?.modelName === 'ExternalSource'
    ) {
      return redirectToDesk(input, state, { error: errorCode(provider, 'already') });
    }
    logger.error(`${TAG} Zernio connect callback failed`, { error });
    return redirectToDesk(input, state, { error: errorCode(provider, 'failed') });
  }
});
