/**
 * Facebook Page / Instagram account connect through Zernio (Zernio's approved Meta app). The
 * desk's existing Connect / Add / Reconnect buttons call the Facebook and Instagram start routes,
 * which hand off to startZernioConnect; Zernio then sends the browser back to
 * zernioConnectCallback. The resulting sources are ordinary facebook/instagram sources named
 * `zernio-{accountId}`.
 *
 * A desk and its accounts never change provider:
 * - a new desk uses META_CONNECT_PROVIDER;
 * - Add account uses the provider of the desk's existing accounts (deskUsesZernio);
 * - Reconnect uses the account's own provider (isZernioSourceName);
 * - while an account is connected (active) through one provider, it cannot be connected through
 *   the other. To move a customer from Meta to Zernio: disconnect the account on its Meta desk,
 *   then create a new desk (which follows META_CONNECT_PROVIDER). The old desk keeps its history.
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

export const isZernioSourceName = (name: string): boolean => name.startsWith('zernio-');

/**
 * Whether this Page/account is connected (active) on any other source, through either provider.
 * A disconnected one does not count, so an account can move to a new desk after a disconnect.
 */
export async function isActiveElsewhere(
  sourceType: ExternalSourcePlatform,
  externalIdentifier: string,
  exceptSourceId?: string,
): Promise<boolean> {
  const other = await db.externalSource.findFirst({
    where: {
      sourceType,
      externalIdentifier,
      isActive: true,
      ...(exceptSourceId && { NOT: { id: exceptSourceId } }),
    },
    select: { id: true },
  });
  return !!other;
}

/** Whether this Page/account is connected (active) through Zernio. Used by the Meta reconnects. */
export async function isActiveOnZernio(sourceType: ExternalSourcePlatform, externalIdentifier: string): Promise<boolean> {
  const zernio = await db.externalSource.findFirst({
    where: { sourceType, externalIdentifier, isActive: true, name: { startsWith: 'zernio-' } },
    select: { id: true },
  });
  return !!zernio;
}

/** The provider a desk already uses for this platform; a desk with no account yet follows the setting. */
export async function deskUsesZernio(
  channelId: string,
  workspaceId: string,
  sourceType: ExternalSourcePlatform,
): Promise<boolean> {
  const existing = await db.externalSource.findFirst({
    where: { channelId, workspaceId, sourceType },
    orderBy: { createdAt: 'asc' },
    select: { name: true },
  });
  return existing ? isZernioSourceName(existing.name) : isZernioConnectEnabled();
}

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
      if (await isActiveElsewhere(sourceType, platformId, state.sourceId)) {
        return redirectToDesk(input, state, { error: errorCode(provider, 'already') });
      }
      // Only an account that is already a Zernio one, and the same Zernio account.
      const updated = await db.externalSource.updateMany({
        where: {
          id: state.sourceId,
          channelId: state.channelId,
          workspaceId: state.workspaceId,
          sourceType,
          name: deskSource.name,
        },
        data: {
          credentials: deskSource.encryptedCredentials,
          displayName: deskSource.displayName,
          isActive: true,
        },
      });
      if (updated.count === 0) return redirectToDesk(input, state, { error: errorCode(provider, 'failed') });
      return redirectToDesk(input, state);
    }

    // One account feeds one desk: refuse it while it is connected anywhere, through either
    // provider. A Zernio account that was disconnected keeps its row (and name), so it is
    // reconnected on its desk rather than connected again.
    const sameZernioAccount = await db.externalSource.findUnique({ where: { name: deskSource.name }, select: { id: true } });
    if (sameZernioAccount || (await isActiveElsewhere(sourceType, platformId))) {
      return redirectToDesk(input, state, { error: errorCode(provider, 'already') });
    }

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
