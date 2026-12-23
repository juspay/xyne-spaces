import { generateKeyPairSync, type KeyObject } from 'crypto';
import { DATA_PLANE_AUDIENCE, SPACES_ISSUER, signEs256 } from '@/claw/jwt';
import { config } from '@/config/env';
import { clawUserTokenClaims, clawUserTokensEnabled, mintClawUserToken } from '../clawUserToken';

jest.mock('@/config/env', () => ({
  config: { enc: { enableDbEncryption: true }, xyneClaw: { delegationPrivateKey: '', delegationKeyId: 'spaces-1' } },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const newKey = (): KeyObject => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const key = newKey();
const settings = config as unknown as { enc: { enableDbEncryption: boolean }; xyneClaw: { delegationPrivateKey: string } };

const claims = { sub: 'user-1', workspaceId: 'ws-1', memberId: 'member-1' };
const now = () => Math.floor(Date.now() / 1000);
const sign = (over: object = {}, typ = 'claw-user+jwt', by = key) =>
  signEs256({ ...claims, iss: SPACES_ISSUER, aud: DATA_PLANE_AUDIENCE, iat: now(), exp: now() + 3600, ...over }, by, 'spaces-1', typ);
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

beforeEach(() => {
  settings.enc.enableDbEncryption = true;
  settings.xyneClaw.delegationPrivateKey = key.export({ type: 'pkcs8', format: 'pem' }).toString();
});

describe('clawUserTokenClaims', () => {
  it('accepts a token the backend minted, for a run of up to 6 hours and its start', () => {
    const token = mintClawUserToken({ ...claims, appId: 'app-1' })!;
    expect(clawUserTokenClaims(token)).toEqual({ ...claims, appId: 'app-1' });
    const { iat, exp } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
    expect(exp - iat).toBe(6.5 * 60 * 60);
    expect(clawUserTokenClaims(sign())).toEqual(claims);
  });

  it.each([
    ['another key', () => sign({}, undefined, newKey())],
    ['another audience', () => sign({ aud: 'xyne-claw-auth' })],
    ['another issuer', () => sign({ iss: 'other' })],
    ['another type (a passkey vouch)', () => sign({}, 'claw-passkey-vouch+jwt')],
    ['its time past', () => sign({ iat: now() - 7200, exp: now() - 3600 })],
    ['too long a life', () => sign({ exp: now() + 7 * 3600 })],
    ['alg none', () => `${b64({ alg: 'none', typ: 'claw-user+jwt', kid: 'spaces-1' })}.${sign().split('.')[1]}.x`],
    ['missing claims', () => sign({ memberId: undefined })],
  ])('refuses a token with %s', (_name, token) => {
    expect(clawUserTokenClaims(token())).toBeUndefined();
  });

  it('is off without a signing key or DB encryption', () => {
    const token = mintClawUserToken(claims)!;
    settings.enc.enableDbEncryption = false;
    expect([clawUserTokensEnabled(), mintClawUserToken(claims), clawUserTokenClaims(token)]).toEqual([false, undefined, undefined]);
    settings.enc.enableDbEncryption = true;
    settings.xyneClaw.delegationPrivateKey = '';
    expect([clawUserTokensEnabled(), mintClawUserToken(claims), clawUserTokenClaims(token)]).toEqual([false, undefined, undefined]);
  });
});
