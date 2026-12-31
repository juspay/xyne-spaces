import { createPublicKey, generateKeyPairSync } from 'crypto';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const mockConfig = {
  xyneClaw: { delegationPrivateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), delegationKeyId: 'k1' },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn() } }));

import { mintClawRevoke } from '@/auth/core/tokens/claw/deviceRevoke';
import { DATA_PLANE_AUDIENCE, SPACES_ISSUER, verifyEs256 } from '@/auth/core/s2s/serviceKeys';

const read = (token: string) =>
  verifyEs256(token, () => createPublicKey(privateKey), { issuer: SPACES_ISSUER, audience: DATA_PLANE_AUDIENCE, typ: 'claw-revoke+jwt', maxLifetimeSeconds: 60 });

it('names the person, for the data plane, for a minute', () => {
  const token = read(mintClawRevoke({ id: 'u-1', memberId: 'm-1' }));
  expect(token).toMatchObject({ payload: { sub: 'u-1', om: 'm-1', jti: expect.any(String) } });
});

it('fails when Spaces has no signing key', () => {
  mockConfig.xyneClaw.delegationPrivateKey = '';
  expect(() => mintClawRevoke({ id: 'u-1', memberId: 'm-1' })).toThrow('CLAW_DELEGATION_PRIVATE_KEY');
});
