import { generateKeyPairSync, webcrypto, type KeyObject } from 'crypto';

const redis = new Map<string, number>();
jest.mock('@/services/redisService', () => ({
  redisService: {
    getClient: () => ({
      incr: async (key: string) => redis.set(key, (redis.get(key) ?? 0) + 1).get(key),
      expire: async () => 1,
      ttl: async () => 300,
    }),
    get: async (key: string) => redis.get(key) ?? null,
    set: async (key: string) => void redis.set(key, 1),
    del: async (key: string) => void redis.delete(key),
  },
}));
jest.mock('@xyne/spec', () => ({ internalApi: { auth: { emailLogin: {} } } }));
jest.mock('@xyne/shared', () => ({ AuthProvider: { EMAIL: 'EMAIL' } }));
jest.mock('@/framework/api', () => {
  class ContractError extends Error {
    constructor(
      public status: number,
      public body: unknown,
    ) {
      super(String(status));
    }
  }
  return { ContractError, controller: (contract: unknown, fn: unknown) => ({ contract, fn }) };
});
jest.mock('@/config/env', () => ({ config: { mtlsService: {} } }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('@/services/emailDomainPolicy', () => ({ isEmailDomainAllowed: () => true }));
jest.mock('@/services/legacyIdentityMigrationHelper', () => ({ migrateLegacyIdentity: jest.fn() }));
jest.mock('@/bypassAcl/userServices', () => ({ findAuthIdentityByEmailData: async () => null }));
jest.mock('@/bypassAcl/authServices', () => ({
  findActiveOrgMember: async (email: string) => ({ email, memberId: 'm1', orgId: 'o1', organization: { name: 'Org' }, role: 'MEMBER' }),
  getLoginPasswordHash: async () => 'hash',
}));
jest.mock('@/utils/passwordUtils', () => ({ DUMMY_PASSWORD_HASH: 'dummy', verifyEmailPassword: async (password: string) => password === PASSWORD }));

import { config } from '@/config/env';
import { mtlsPasswordKeyReady } from '@/services/mtlsPasswordBox';
import { logger } from '@/utils/logger';
import { emailLogin } from './auth.controller';

const PASSWORD = 'pässword@123';
const EMAIL = 'asha@x.com';
const pair = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = (key: KeyObject) => key.export({ type: 'pkcs8', format: 'pem' }).toString().replace(/\n/g, '\\n');
const spaces = pair();
const other = pair();

/** As the enrollment page does it, with WebCrypto. */
async function seal(password: string, { email = EMAIL, to = spaces.publicKey } = {}): Promise<Buffer> {
  const { subtle } = webcrypto;
  const P256 = { name: 'ECDH', namedCurve: 'P-256' };
  const peer = await subtle.importKey('spki', to.export({ type: 'spki', format: 'der' }), P256, true, []);
  const eph = (await subtle.generateKey(P256, true, ['deriveBits'])) as webcrypto.CryptoKeyPair;
  const point = Buffer.from(await subtle.exportKey('raw', eph.publicKey));
  const salt = Buffer.concat([point, Buffer.from(await subtle.exportKey('raw', peer))]);
  const secret = await subtle.importKey('raw', await subtle.deriveBits({ name: 'ECDH', public: peer }, eph.privateKey, 256), 'HKDF', false, ['deriveKey']);
  const hkdf = { name: 'HKDF', hash: 'SHA-256', salt, info: Buffer.from('mtls-password/v1') };
  const key = await subtle.deriveKey(hkdf, secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = webcrypto.getRandomValues(Buffer.alloc(12));
  return Buffer.concat([point, iv, Buffer.from(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Buffer.from(email) }, key, Buffer.from(password)))]);
}

const login = (body: object) =>
  (emailLogin as unknown as { fn: (input: { body: object }) => Promise<{ success: boolean }> })
    .fn({ body: { email: EMAIL, ...body } })
    .then(answer => answer.success, (error: { status: number; body: { error: string } }) => `${error.status} ${error.body.error}`);
const sealed = async (...args: Parameters<typeof seal>) => ({ sealedPassword: (await seal(...args)).toString('base64') });

beforeEach(() => {
  redis.clear();
  jest.mocked(logger.error).mockClear();
  config.mtlsService.passwordPrivateKey = pem(spaces.privateKey);
});

it('opens a sealed password, and accepts the plain form of an older mTLS service', async () => {
  expect(await login({ email: ' Asha@X.com ', ...(await sealed(PASSWORD)) })).toBe(true);
  expect(await login({ password: PASSWORD })).toBe(true);
});

it('opens a box for each configured key, so a key can be replaced', async () => {
  config.mtlsService.passwordPrivateKey = pem(other.privateKey) + pem(spaces.privateKey);
  expect(await login(await sealed(PASSWORD))).toBe(true);
  expect(await login(await sealed(PASSWORD, { to: other.publicKey }))).toBe(true);
});

it('is not ready when one of the keys is damaged, but still opens a box for the good key', async () => {
  const ec = (key: KeyObject) => key.export({ type: 'sec1', format: 'pem' }).toString();
  config.mtlsService.passwordPrivateKey = ec(other.privateKey) + ec(spaces.privateKey);
  expect(mtlsPasswordKeyReady()).toBe(true);
  expect(await login(await sealed(PASSWORD))).toBe(true);
  config.mtlsService.passwordPrivateKey = pem(spaces.privateKey) + pem(other.privateKey).replace('KEY-----', 'KEY-----!');
  expect(mtlsPasswordKeyReady()).toBe(false);
  expect(await login(await sealed(PASSWORD))).toBe(true);
});

it('answers a box it cannot open with its own error, and never counts it as a wrong password', async () => {
  const changed = await seal(PASSWORD);
  changed[changed.length - 1] ^= 1;
  const unreadable = [
    await sealed(PASSWORD, { to: other.publicKey }),
    await sealed(PASSWORD, { email: 'someone@x.com' }),
    { sealedPassword: changed.toString('base64') },
    { sealedPassword: '' },
    { sealedPassword: 'not a box' },
    { sealedPassword: Buffer.alloc(200, 4).toString('base64') },
  ];
  for (const body of unreadable) {
    expect(await login({ password: PASSWORD, ...body })).toBe('400 SEALED_PASSWORD_UNREADABLE');
  }
  config.mtlsService.passwordPrivateKey = '';
  expect(mtlsPasswordKeyReady()).toBe(false);
  expect(await login(await sealed(PASSWORD))).toBe('400 SEALED_PASSWORD_UNREADABLE');
  expect(redis.size).toBe(0);
  const logged = JSON.stringify(jest.mocked(logger.error).mock.calls);
  for (const { sealedPassword } of unreadable.filter(body => body.sealedPassword)) expect(logged).not.toContain(sealedPassword);
});

it('checks the password length after opening, and bounds the box', async () => {
  expect(await login(await sealed('x'.repeat(129)))).toBe('400 Bad Request');
  expect(await login(await sealed(''))).toBe('400 Bad Request');
  expect(await login(await sealed('€'.repeat(128)))).toBe(false);
  expect(await login({ sealedPassword: 'A'.repeat(4097) })).toBe('400 Bad Request');
});

it('locks out after five wrong sealed passwords', async () => {
  for (let i = 0; i < 5; i++) expect(await login(await sealed('wrong'))).toBe(false);
  expect(await login(await sealed(PASSWORD))).toBe(false);
});
