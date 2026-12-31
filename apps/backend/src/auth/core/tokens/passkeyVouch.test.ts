import { generateKeyPairSync, type KeyExportOptions } from 'crypto';

const spaces = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const mockConfig = {
  xyneClaw: {
    delegationPrivateKey: spaces.privateKey.export({ type: 'pkcs8', format: 'pem' } as KeyExportOptions<'pem'>).toString(),
    delegationKeyId: 'spaces-1',
  },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
jest.mock('@/database/tenant/context', () => ({ runAsSystem: (fn: () => unknown) => fn() }));
jest.mock('@/auth/core/sessions/authSessionService', () => ({ AuthSessionStatus: { ACTIVE: 'ACTIVE' } }));

const mockSessions: Record<string, { orgMemberId: string; createdAt: Date }> = {};
const orgOf = (om: string) => (om === 'om-1' ? 'org-1' : 'org-2');
const mockUsers = [
  { id: 'u-ws1', orgMemberId: 'om-1', status: 'ACTIVE' },
  { id: 'u-ws2', orgMemberId: 'om-1', status: 'ACTIVE' },
  { id: 'u-other', orgMemberId: 'om-2', status: 'ACTIVE' },
];
const mockBindings: Array<{ clawUserId: string; orgMemberId: string; orgId: string; spacesUserId: string }> = [];
jest.mock('@/database/client', () => ({
  db: {
    authSession: {
      findFirst: jest.fn(async ({ where }: { where: { id: string; orgMemberId: string } }) => {
        const s = mockSessions[where.id];
        return s && s.orgMemberId === where.orgMemberId ? { createdAt: s.createdAt, orgId: orgOf(s.orgMemberId) } : null;
      }),
    },
    user: {
      findMany: jest.fn(async ({ where }: { where: { orgMemberId: string } }) =>
        mockUsers.filter((u) => u.orgMemberId === where.orgMemberId).map((u) => ({ id: u.id }))
      ),
    },
    orgMember: {
      findUnique: jest.fn(async ({ where }: { where: { memberId: string } }) => ({ email: `${where.memberId}@example.com` })),
    },
    clawUserBinding: {
      findUnique: jest.fn(async ({ where }: { where: { clawUserId: string } }) => mockBindings.find((b) => b.clawUserId === where.clawUserId) ?? null),
      findMany: jest.fn(async ({ where }: { where: { orgMemberId: string } }) =>
        mockBindings.filter((b) => b.orgMemberId === where.orgMemberId).map((b) => ({ clawUserId: b.clawUserId }))
      ),
      create: jest.fn(async ({ data }: { data: { clawUserId: string; orgMemberId: string; orgId: string; spacesUserId: string } }) => {
        if (mockBindings.some((b) => b.clawUserId === data.clawUserId)) throw Object.assign(new Error('unique'), { code: 'P2002' });
        mockBindings.push(data);
        return data;
      }),
    },
  },
}));

import { api, clawSessionRoutes } from '@xyne/spec';
import { bindClawUser, mintPasskeyVouch, VouchBody } from '@/auth/core/tokens/passkeyVouch';

const claimsOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
const headerOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[0], 'base64url').toString());
const asked = { challenge: 'challenge-abcdefghijkl', passkey: 'ab'.repeat(32) };
const user = { id: 'u-ws1', memberId: 'om-1', sid: 's-1' };

describe('mintPasskeyVouch', () => {
  beforeEach(() => {
    mockSessions['s-1'] = { orgMemberId: 'om-1', createdAt: new Date(Date.now() - 60_000) };
    mockBindings.length = 0;
  });

  it("vouches for the signed-in person, naming their email, every Spaces id they have, the passkey and the data plane's challenge", async () => {
    const out = await mintPasskeyVouch(user, asked);
    if (!out.ok) throw new Error(out.error);
    const c = claimsOf(out.spacesVouch);
    expect(headerOf(out.spacesVouch)).toMatchObject({ alg: 'ES256', typ: 'claw-passkey-vouch+jwt', kid: 'spaces-1' });
    expect(c).toMatchObject({ iss: 'xyne-spaces', aud: 'xyne-claw-data-plane', sub: 'u-ws1', om: 'om-1', prp: 'claw-first-passkey', chal: asked.challenge, pk: asked.passkey, email: 'om-1@example.com' });
    expect(c.ids).toEqual(['u-ws1', 'u-ws2']);
    expect(c.cids).toEqual([]);
    expect(c.exp - c.iat).toBe(300);
    expect(c.auth_time).toBe(Math.floor(mockSessions['s-1'].createdAt.getTime() / 1000));
  });

  it('vouches on an older session too: the emailed code follows', async () => {
    mockSessions['s-1'].createdAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    expect(await mintPasskeyVouch(user, asked)).toMatchObject({ ok: true });
  });

  it('asks for a new sign-in when the session is unknown or another person', async () => {
    expect(await mintPasskeyVouch({ ...user, sid: undefined }, asked)).toMatchObject({ error: 'sign-in-again' });
    mockSessions['s-2'] = { orgMemberId: 'om-2', createdAt: new Date() };
    expect(await mintPasskeyVouch({ ...user, sid: 's-2' }, asked)).toMatchObject({ error: 'sign-in-again' });
  });
});

describe('the vouch route', () => {
  it("takes the person's own Spaces session, not claw-auth's Claw session token", () => {
    expect(clawSessionRoutes as readonly unknown[]).not.toContain(api.clawAgents.passkeyVouch);
  });
});

describe('VouchBody', () => {
  it('needs the challenge and the hash of one passkey', () => {
    expect(VouchBody.safeParse(asked).success).toBe(true);
    for (const passkey of [undefined, '', 'AB'.repeat(32), 'ab']) expect(VouchBody.safeParse({ ...asked, passkey }).success).toBe(false);
  });
});

describe('bindClawUser', () => {
  beforeEach(() => {
    mockSessions['s-1'] = { orgMemberId: 'om-1', createdAt: new Date(Date.now() - 60_000) };
    mockSessions['s-2'] = { orgMemberId: 'om-2', createdAt: new Date(Date.now() - 60_000) };
    mockBindings.length = 0;
  });

  it("binds a Claw user id to the person, and the vouch then names it in cids", async () => {
    expect(await bindClawUser(user, 'claw-user-a')).toEqual({ ok: true });
    expect(mockBindings).toEqual([{ clawUserId: 'claw-user-a', orgMemberId: 'om-1', orgId: 'org-1', spacesUserId: 'u-ws1' }]);
    const out = await mintPasskeyVouch(user, asked);
    if (!out.ok) throw new Error(out.error);
    expect(claimsOf(out.spacesVouch).cids).toEqual(['claw-user-a']);
  });

  it('accepts binding the same id to the same person again, from any of their workspaces', async () => {
    expect(await bindClawUser(user, 'claw-user-a')).toEqual({ ok: true });
    expect(await bindClawUser({ id: 'u-ws2', memberId: 'om-1', sid: 's-1' }, 'claw-user-a')).toEqual({ ok: true });
    expect(mockBindings).toHaveLength(1);
  });

  it("never moves an id bound to someone else, and the other person's vouch never names it", async () => {
    expect(await bindClawUser(user, 'claw-user-a')).toEqual({ ok: true });
    const other = { id: 'u-other', memberId: 'om-2', sid: 's-2' };
    expect(await bindClawUser(other, 'claw-user-a')).toEqual({ ok: false, status: 409, error: 'bound-to-another-person' });
    const out = await mintPasskeyVouch(other, asked);
    if (!out.ok) throw new Error(out.error);
    expect(claimsOf(out.spacesVouch).cids).toEqual([]);
  });

  it('binds on an older session too, but not without one', async () => {
    mockSessions['s-1'].createdAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    expect(await bindClawUser(user, 'claw-user-a')).toEqual({ ok: true });
    expect(await bindClawUser({ ...user, sid: undefined }, 'claw-user-b')).toEqual({ ok: false, status: 403, error: 'sign-in-again' });
  });
});
