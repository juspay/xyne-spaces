/**
 * Spaces' word to Claw's data plane that a person signed out or was deactivated: everything they
 * approved with a passkey ends (xyne-claw-encryption plane/devices.rs `spaces_revoke`). claw-auth
 * only carries it.
 *
 * Claims: iss "xyne-spaces", aud "xyne-claw-data-plane", typ "claw-revoke+jwt", sub <Spaces user
 * id>, om <org member id: the person their passkeys were vouched for>, iat, exp (iat + 1 min),
 * jti (used once).
 */

import { randomUUID } from 'crypto';
import { DATA_PLANE_AUDIENCE, SPACES_ISSUER, signSpacesJwt } from '@/auth/core/s2s/serviceKeys';

const REVOKE_TYP = 'claw-revoke+jwt';
const LIFETIME_SECONDS = 60;

export function mintClawRevoke(user: { id: string; memberId: string }): string {
  const now = Math.floor(Date.now() / 1000);
  const token = signSpacesJwt(
    { iss: SPACES_ISSUER, aud: DATA_PLANE_AUDIENCE, sub: user.id, om: user.memberId, iat: now, exp: now + LIFETIME_SECONDS, jti: randomUUID() },
    REVOKE_TYP
  );
  if (!token) throw new Error('CLAW_DELEGATION_PRIVATE_KEY is not configured');
  return token;
}
