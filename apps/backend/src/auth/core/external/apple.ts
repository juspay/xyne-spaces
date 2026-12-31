import jwt from 'jsonwebtoken';

/** APNs provider token: ES256 with the team's push key, `iss` the team, `kid` the key. */
export function signApnsProviderToken(signing: { key: string; keyId: string; teamId: string }, nowMs: number): string {
  return jwt.sign({ iss: signing.teamId, iat: Math.floor(nowMs / 1000) }, signing.key, {
    algorithm: 'ES256',
    header: { alg: 'ES256', kid: signing.keyId },
  });
}

/** App Store Connect API token for an individual key (`sub: 'user'`): ES256 with the stored private key. Throws if the key can't sign. */
export function signAppStoreConnectToken(
  credentials: { privateKey: string; keyId: string },
  claims: { iat: number; exp: number; aud: string },
): string {
  return jwt.sign({ sub: 'user', ...claims }, credentials.privateKey, { algorithm: 'ES256', keyid: credentials.keyId });
}
