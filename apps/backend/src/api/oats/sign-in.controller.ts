import { UserStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { getSdkSsoSignedInUserData } from '@/bypassAcl/sdkSsoServices';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { ContractError, controller, html, redirect, type InvalidRequest } from '@/framework/api';
import { oatsAppSignInLimiter, oatsAppTokenLimiter } from '@/middleware/rateLimiters';
import { sdkSsoService } from '@/services/sdkSsoService';
import { decideSignIn, pendingSignIn, readSignInAsk, redeemCode, startSignIn, OATS_CLIENT_ID } from '@/services/oatsApp/oatsSignIn';
import { isOatsAppEnabled } from '@/services/speechFlags';
import { logger } from '@/utils/logger';

// ─── The Xyne Oats app's sign-in (services/oatsApp/oatsSignIn.ts has the flow) ───────────────────

/**
 * How long a spent refresh token still answers with the pair it was traded for. The app tries
 * again about a minute after an answer it never got, longer than an SDK client does.
 */
const REFRESH_GRACE_SECONDS = 600;

/** A refusal in RFC 6749's words. `invalid_grant` ends the app's sign-in; anything else it retries. */
const refused = (status: number, error: string): ContractError => new ContractError(status, { error });
const invalidRequest: InvalidRequest = () => refused(400, 'invalid_request');

const refusalPage = (problem: string): string => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign-in not possible</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; max-width: 32rem; margin: 20vh auto; padding: 0 1.5rem">
<h1 style="font-size: 1.25rem">Sign-in not possible</h1>
<p>${problem} Close this page and sign in again from the app.</p>
</body>
</html>`;

export const oatsAppAuthorize = controller(api.oats.signIn.authorize, { rateLimit: oatsAppSignInLimiter }, async ({ query, ip }) => {
  const ask = readSignInAsk(query);
  // Never sent back to the callback: it is not known to be the app's.
  if ('problem' in ask) return html(refusalPage(ask.problem), { status: 400 });
  const id = await startSignIn(ask, ip ?? null);
  return redirect(`${config.frontendUrl}/sdk-sso/app?request=${encodeURIComponent(id)}`);
});

export const oatsAppSignInRequest = controller(api.oats.signIn.request, async ({ params, user }) => {
  if (!(await isOatsAppEnabled(user!))) throw refused(403, 'not_enabled');
  const request = await pendingSignIn(params.requestId);
  if (!request) throw refused(404, 'not_found');
  return {
    app: 'Xyne Oats',
    deviceName: request.deviceName,
    ip: request.ip,
    createdAt: request.createdAt,
    sessionExpiresIn: config.session.expiryDays * 24 * 60 * 60,
  };
});

export const oatsAppSignInDecide = controller(api.oats.signIn.decide, async ({ params, body, user }) => {
  let approver: { userId: string; workspaceId: string } | null = null;
  if (body.approved) {
    if (!(await isOatsAppEnabled(user!))) throw refused(403, 'not_enabled');
    // Read again: someone who has left or been deactivated is refused here.
    const active = await db.user.findFirst({
      where: { id: user!.id, leftAt: null, status: UserStatus.ACTIVE },
      select: { id: true, workspaceId: true },
    });
    if (!active) throw refused(403, 'access_denied');
    approver = { userId: active.id, workspaceId: active.workspaceId };
  }
  const redirectTo = await decideSignIn(params.requestId, approver);
  if (!redirectTo) throw refused(404, 'not_found');
  logger.info('[OatsApp] Sign-in decided', { userId: user!.id, approved: body.approved });
  return { redirectTo };
});

interface IssuedSession {
  userId: string;
  token: string;
  expiresAt: number;
  refreshToken: string;
}

async function answerWith({ userId, token, expiresAt, refreshToken }: IssuedSession) {
  const user = await getSdkSsoSignedInUserData(userId);
  if (!user) throw refused(400, 'invalid_grant');
  return {
    access_token: token,
    token_type: 'Bearer' as const,
    expires_in: Math.max(1, Math.floor((expiresAt - Date.now()) / 1000)),
    refresh_token: refreshToken,
    user: { id: user.id, email: user.email, name: user.name },
  };
}

export const oatsAppToken = controller(
  api.oats.signIn.token,
  { rateLimit: oatsAppTokenLimiter, invalidRequest },
  async ({ body, ip, userAgent }, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (body.client_id !== OATS_CLIENT_ID) throw refused(400, 'invalid_client');

    if (body.grant_type === 'authorization_code') {
      const signedIn = await redeemCode({
        code: body.code ?? '',
        verifier: body.code_verifier ?? '',
        redirectUri: body.redirect_uri ?? '',
      });
      if (!signedIn) throw refused(400, 'invalid_grant');
      const { userId, workspaceId, deviceName } = signedIn;
      const origin = { ip: ip ?? null, userAgent: userAgent ?? null };
      const session = await sdkSsoService.startRefreshSession({ userId, workspaceId }, origin, { name: OATS_CLIENT_ID, deviceName });
      return answerWith({ userId, ...session });
    }

    if (body.grant_type === 'refresh_token') {
      const result = await sdkSsoService.refresh(body.refresh_token ?? '', { graceSeconds: REFRESH_GRACE_SECONDS, client: OATS_CLIENT_ID });
      if (result.status === 'busy') throw refused(503, 'temporarily_unavailable');
      if (result.status !== 'refreshed') throw refused(400, 'invalid_grant');
      return answerWith(result.session);
    }

    throw refused(400, 'unsupported_grant_type');
  },
);
