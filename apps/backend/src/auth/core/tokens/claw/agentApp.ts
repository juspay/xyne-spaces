import { randomUUID } from 'crypto';
import { z } from 'zod';
import { findAgentBotInstall } from '@/bypassAcl/workspace/claw';
import { SPACES_API_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from '@/auth/core/s2s/serviceKeys';
import { CLAW_APP_TYP } from '@/auth/core/readToken';
import type { AgentInstall } from '@/claw/agentApps';

/**
 * A Claw agent's app token (claw/agentApps.ts says why agents get one): ES256, signed by Spaces, lives
 * 10 minutes. Header typ "claw-app+jwt", claims { iss "xyne-spaces", aud "xyne-spaces-api", appId,
 * userId (the bot), iid (installed app), ws, iat, exp, jti }.
 */

const TOKEN_LIFETIME_SECONDS = 600;

/** A 10-minute token for the agent install, or undefined when Spaces has no signing key. */
export function mintAgentAppToken(install: AgentInstall): { token: string; expiresAt: number } | undefined {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + TOKEN_LIFETIME_SECONDS;
  const token = signSpacesJwt(
    {
      iss: SPACES_ISSUER,
      aud: SPACES_API_AUDIENCE,
      appId: install.appId,
      userId: install.botUserId,
      iid: install.installedAppId,
      ws: install.workspaceId,
      iat: now,
      exp,
      jti: randomUUID(),
    },
    CLAW_APP_TYP
  );
  return token ? { token, expiresAt: exp } : undefined;
}

const AgentClaims = z.object({
  appId: z.string().min(1),
  userId: z.string().min(1),
  iid: z.string().min(1),
  ws: z.string().min(1),
});

/**
 * The agent install an agent app token is for: signature, expiry, and that the install still
 * exists with that bot, in that workspace, as an AGENT. Null otherwise.
 */
export async function verifyAgentAppToken(token: string): Promise<AgentInstall | null> {
  const result = verifyEs256(token, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: SPACES_API_AUDIENCE,
    typ: CLAW_APP_TYP,
    maxLifetimeSeconds: TOKEN_LIFETIME_SECONDS,
  });
  if (typeof result === 'string') return null;
  const claims = AgentClaims.safeParse(result.payload);
  if (!claims.success) return null;
  const { appId, userId, iid, ws } = claims.data;
  const install = await findAgentBotInstall({ appId, botUserId: userId, workspaceId: ws });
  return install && install.installedAppId === iid ? install : null;
}
