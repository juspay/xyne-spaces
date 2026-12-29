import { createHash, generateKeyPairSync, randomUUID, sign, type KeyExportOptions, type KeyObject } from 'crypto';
import type { Request, Response, NextFunction } from 'express';

const pem = (k: KeyObject, type: 'pkcs8' | 'spki') => k.export({ type, format: 'pem' } as KeyExportOptions<'pem'>).toString();
const spaces = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const claw = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const runtime = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

const mockConfig = {
  xyneClaw: {
    delegationPrivateKey: pem(spaces.privateKey, 'pkcs8'),
    delegationKeyId: 'spaces-1',
    servicePublicKeys: JSON.stringify({ 'claw-1': pem(claw.publicKey, 'spki') }),
    runtimePublicKeys: JSON.stringify({ 'runtime-1': pem(runtime.publicKey, 'spki') }),
  },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
const seen = new Set<string>();
jest.mock('@/services/redisService', () => ({
  redisService: { set: jest.fn(async (k: string) => (seen.has(k) ? false : (seen.add(k), true))) },
}));

import { authenticateService, scopeTokenHash, serviceAuthHeaders, verifyServiceAssertion } from './serviceAuth';
import { verifyEs256, spacesPublicKey } from './jwt';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function assertion(key: typeof claw.privateKey, kid: string, claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: 'ES256', typ: 'xyne-service+jwt', kid })}.${b64({ iss: 'xyne-claw-auth', aud: 'xyne-spaces', iat: now, exp: now + 60, jti: randomUUID(), htm: 'POST', htu: '/api/claw-agents/service/token', ...claims })}`;
  return `${input}.${sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
async function call(gate: ReturnType<typeof authenticateService>, token: string) {
  const req = { headers: { 'x-service-assertion': token }, method: 'POST', originalUrl: '/api/claw-agents/service/token' } as unknown as Request;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
  const next = jest.fn() as unknown as NextFunction;
  await gate(req, res, next);
  return { req, res: res as unknown as { status: jest.Mock }, next: next as unknown as jest.Mock };
}

describe('authenticateService', () => {
  it('accepts claw-auth and the runtime, each only with its own key', async () => {
    const gate = authenticateService('xyne-claw-auth', 'xyne-claw');
    expect((await call(gate, assertion(claw.privateKey, 'claw-1'))).next).toHaveBeenCalled();
    const r = await call(gate, assertion(runtime.privateKey, 'runtime-1', { iss: 'xyne-claw' }));
    expect(r.next).toHaveBeenCalled();
    expect(r.req.clawService?.iss).toBe('xyne-claw');
    // runtime key claiming to be claw-auth, and claw-auth's key claiming to be the runtime
    expect((await call(gate, assertion(runtime.privateKey, 'claw-1'))).res.status).toHaveBeenCalledWith(401);
    expect((await call(gate, assertion(claw.privateKey, 'runtime-1', { iss: 'xyne-claw' }))).res.status).toHaveBeenCalledWith(401);
  });

  it('refuses callers the route does not list, and replays', async () => {
    expect((await call(authenticateService('xyne-claw-auth'), assertion(runtime.privateKey, 'runtime-1', { iss: 'xyne-claw' }))).res.status).toHaveBeenCalledWith(401);
    const t = assertion(claw.privateKey, 'claw-1');
    expect((await call(authenticateService('xyne-claw-auth'), t)).next).toHaveBeenCalled();
    expect((await call(authenticateService('xyne-claw-auth'), t)).res.status).toHaveBeenCalledWith(401);
  });

  it("Spaces signs its outbound calls with its own key, bound to the path", () => {
    const h = serviceAuthHeaders('xyne-claw-auth', 'post', 'http://claw-auth:3003/claw/api/v1/internal/agents/check?x=1');
    const v = verifyEs256(h['x-service-assertion'], spacesPublicKey, { issuer: 'xyne-spaces', audience: 'xyne-claw-auth', typ: 'xyne-service+jwt', maxLifetimeSeconds: 120 });
    expect(typeof v).not.toBe('string');
    if (typeof v !== 'string') expect(v.payload).toMatchObject({ htm: 'POST', htu: '/claw/api/v1/internal/agents/check' });
  });

  it('binds the query by its hash, so the workspace facts in it are signed', () => {
    const query = 'workspaceId=ws1&spacesOrgId=org1&workspaceStatus=ACTIVE&spacesOrgName=Acme';
    const read = (url: string) => {
      const v = verifyEs256(serviceAuthHeaders('xyne-claw-auth', 'GET', url)['x-service-assertion'], spacesPublicKey, { issuer: 'xyne-spaces', audience: 'xyne-claw-auth', typ: 'xyne-service+jwt', maxLifetimeSeconds: 120 });
      return typeof v === 'string' ? undefined : v.payload;
    };
    expect(read(`http://claw-auth:3003/claw/api/v1/internal/agents/installed?${query}`)).toMatchObject({
      htu: '/claw/api/v1/internal/agents/installed',
      qh: createHash('sha256').update(query).digest('hex'),
    });
    expect(read('http://claw-auth:3003/claw/api/v1/internal/agents/installed')?.qh).toBeUndefined();
  });

  it('carries the hash of the scope token sent with the call, and none without one', () => {
    const read = (scopeToken?: string) => {
      const v = verifyEs256(serviceAuthHeaders('xyne-claw-auth', 'POST', 'http://claw-auth:3003/x', '{}', scopeToken)['x-service-assertion'], spacesPublicKey, { issuer: 'xyne-spaces', audience: 'xyne-claw-auth', typ: 'xyne-service+jwt', maxLifetimeSeconds: 120 });
      return typeof v === 'string' ? undefined : v.payload;
    };
    // SHA-256("abc"), base64url without padding.
    expect(scopeTokenHash('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
    expect(read('a.b.c')?.sth).toBe(createHash('sha256').update('a.b.c').digest('base64url'));
    expect(read()?.sth).toBeUndefined();
    expect(read('')?.sth).toBeUndefined();
  });

  it('takes a call that needs a signed body only with the body its assertion signed', async () => {
    const path = '/internal/claw/brain-build-ended';
    const body = JSON.stringify({ userId: 'u1', workspaceId: 'w1' });
    const bh = createHash('sha256').update(body).digest('hex');
    const check = async (claims: Record<string, unknown>, received: string) =>
      (await verifyServiceAssertion(assertion(claw.privateKey, 'claw-1', { htm: 'POST', htu: path, ...claims }), 'POST', path, ['xyne-claw-auth'], { body: Buffer.from(received) })).ok;
    expect(await check({ bh }, body)).toBe(true);
    expect(await check({ bh }, body.replace('u1', 'u2'))).toBe(false);
    expect(await check({}, body)).toBe(false);
  });
});
