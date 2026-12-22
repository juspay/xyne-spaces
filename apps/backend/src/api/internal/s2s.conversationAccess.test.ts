import {
  generateKeyPairSync,
  randomUUID,
  sign,
  type KeyExportOptions,
  type KeyObject,
} from 'crypto';

const pem = (k: KeyObject, type: 'pkcs8' | 'spki') =>
  k.export({ type, format: 'pem' } as KeyExportOptions<'pem'>).toString();
const spaces = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const claw = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

const mockConfig = {
  internalS2sKey: 'shared-s2s-key',
  xyneClaw: {
    delegationPrivateKey: pem(spaces.privateKey, 'pkcs8'),
    delegationKeyId: 'spaces-1',
    servicePublicKeys: JSON.stringify({ 'claw-1': pem(claw.publicKey, 'spki') }),
    runtimePublicKeys: JSON.stringify({}),
  },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
const seen = new Set<string>();
jest.mock('@/services/redisService', () => ({
  redisService: { set: jest.fn(async (k: string) => (seen.has(k) ? false : (seen.add(k), true))) },
}));
jest.mock('@xyne/spec', () => ({
  api: { internal: new Proxy({}, { get: (_target, name) => ({ name }) }) },
}));
jest.mock('@/framework/api', () => ({
  controller: (contract: unknown, options: unknown, fn: unknown) => ({ contract, options, fn }),
  ContractError: class ContractError extends Error {},
}));
jest.mock('./sdlc.controller', () => ({
  s2sKey: async (input: { headers: Record<string, string> }) => {
    if (input.headers['x-s2s-key'] !== 'shared-s2s-key')
      throw new Error('Invalid or missing S2S key');
  },
}));
jest.mock('@/bypassAcl/apiRouteServices', () => ({}));
jest.mock('@/controllers/clawCallAiCallback.handler', () => ({}));
jest.mock('@/services/twinReplyDraftService', () => ({}));
jest.mock('@/workflowsV2/agents/callback', () => ({}));

import { internalConversationAccess } from './s2s.controller';

const PATH = '/api/internal/conversation-access';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

function clawAssertion(path = PATH): string {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: 'ES256', typ: 'xyne-service+jwt', kid: 'claw-1' })}.${b64({
    iss: 'xyne-claw-auth',
    aud: 'xyne-spaces',
    iat: now,
    exp: now + 60,
    jti: randomUUID(),
    htm: 'POST',
    htu: path,
  })}`;
  return `${input}.${sign('sha256', Buffer.from(input), { key: claw.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

type Check = (input: {
  headers: Record<string, string>;
  route: { method: string; path: string };
}) => Promise<void>;

const checks = (
  internalConversationAccess as unknown as { options: { checks: Record<string, Check> } }
).options.checks;

async function admits(headers: Record<string, string>): Promise<boolean> {
  try {
    for (const check of Object.values(checks)) {
      await check({ headers, route: { method: 'POST', path: PATH } });
    }
    return true;
  } catch {
    return false;
  }
}

describe('POST /internal/conversation-access auth', () => {
  it("admits claw-auth's signed call, the way claw-auth sends it", async () => {
    expect(await admits({ 'x-service-assertion': clawAssertion() })).toBe(true);
  });

  it('refuses a bare S2S key, an assertion for another path, and no credentials', async () => {
    expect(await admits({ 'x-s2s-key': 'shared-s2s-key' })).toBe(false);
    expect(await admits({ 'x-service-assertion': clawAssertion('/api/internal/postAsUser') })).toBe(
      false
    );
    expect(await admits({})).toBe(false);
  });
});
