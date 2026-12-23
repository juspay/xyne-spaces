import { createDecipheriv, createHash, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = 'github.com/acme';
/** TEST ONLY: shaped like a fine-grained GitHub token, made up here. */
const TOKEN = `github_pat_${'TESTONLY'.repeat(4)}`;
/** TEST ONLY: made new for every run, and gone when it ends. */
const GATEWAY = generateKeyPairSync('rsa', { modulusLength: 3072 });
const PUBLIC_KEY = `7:${GATEWAY.publicKey
  .export({ type: 'spki', format: 'der' })
  .toString('base64')}`;
/** Opens a box as the git gateway does, for this org's use of the git org and this person. */
function open(box: string, aad: string): string {
  const [wrapped, iv, ct] = box
    .split('.')
    .slice(2)
    .map(part => Buffer.from(part, 'base64url')) as [Buffer, Buffer, Buffer];
  const key = privateDecrypt({ key: GATEWAY.privateKey, oaepHash: 'sha256' }, wrapped);
  const aes = createDecipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(aad));
  aes.setAuthTag(ct.subarray(-16));
  return Buffer.concat([aes.update(ct.subarray(0, -16)), aes.final()]).toString();
}
const session = vi.hoisted(() => ({ user: null as { memberId: string } | null }));

const device = vi.hoisted(() => ({ signed: [] as unknown[], approved: true, ensured: 0 }));
vi.mock('../../../../../../packages/xyne-claw-shared/browser/device', () => {
  class HttpError extends Error {
    constructor(
      readonly status: number,
      readonly reason: string,
    ) {
      super(reason);
    }
  }
  return {
    HttpError,
    deviceClient: () => ({
      ensure: () => {
        device.ensured += 1;
        device.approved = true;
        return Promise.resolve();
      },
    }),
    sandboxSignature: (what: unknown) => {
      if (!device.approved) return Promise.reject(new HttpError(0, 'device-not-approved'));
      device.signed.push(what);
      return Promise.resolve('TEST-ONLY-signature');
    },
  };
});
vi.mock('../../clients/apiClient', () => ({ apiInstance: {} }));
vi.mock('../../../machines/authMachine', () => ({
  authActor: { getSnapshot: () => ({ context: { user: session.user } }) },
}));
vi.mock('../../../utils/logger', () => ({ logger: {}, Event: {} }));
vi.mock('../clawRequest', () => ({ CLAW_API_BASE: '' }));

/** The module as a build with `value` has it. */
async function builtWith(value?: string) {
  vi.resetModules();
  vi.stubEnv('VITE_GIT_ORG_TOKEN_PUBLIC_KEY', value);
  return (await import('../gitOrgTokenKey')).GIT_ORG_TOKEN_KEY;
}

beforeEach(() => {
  Object.assign(device, { signed: [], approved: true, ensured: 0 });
  session.user = { memberId: 'member-1' };
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a typed git org token leaves the browser in a box for the git gateway only', () => {
  it("the gateway's key is the build's; with none, or not such a key, there is none", async () => {
    expect((await builtWith(PUBLIC_KEY))?.kid).toBe('7');
    for (const value of [undefined, '', PUBLIC_KEY.slice(2), `${PUBLIC_KEY}\n`, '7:VEVTVA=='])
      expect(await builtWith(value), String(value)).toBeNull();
  });

  it.each([
    ['an approved browser', true],
    ['a browser that has to be approved first', false],
  ])("signs the box's hash for its path, with %s", async (_what, approved) => {
    device.approved = approved;
    const key = await builtWith(PUBLIC_KEY);
    const { clawOrgTokenBox } = await import('../clawDevice');
    const path = `sandbox-org-token/acme-web/req-1/${ORG}`;
    const sent = await clawOrgTokenBox(
      key!,
      { path, clawOrg: 'org-a', org: ORG, token: TOKEN },
      {},
    );
    expect(Object.keys(sent).sort()).toEqual(['box', 'deviceSignature']);
    expect(sent.box).toMatch(/^v2\.7\.[\w-]{512}\.[\w-]{16}\.[\w-]+$/);
    expect(JSON.stringify([sent, device.signed])).not.toContain(TOKEN);
    expect(device.signed).toEqual([
      {
        op: 'sandbox-org-token',
        path,
        hash: createHash('sha256').update(sent.box).digest('hex'),
      },
    ]);
    expect(device.ensured).toBe(approved ? 0 : 1);
    // the box is the signed-in person's: it opens under their name, and nobody else's
    expect(open(sent.box, `xyne-org-git-token/v2/org-a/${ORG}/member-1`)).toBe(TOKEN);
    expect(() => open(sent.box, `xyne-org-git-token/v2/org-a/${ORG}/member-2`)).toThrow();
    expect(() => open(sent.box, `xyne-org-git-token/v2/org-b/${ORG}/member-1`)).toThrow();
  });

  it.each([
    ['nobody', null],
    ['a session still being read', { memberId: '' }],
  ])('encrypts nothing for %s signed in', async (_what, user) => {
    session.user = user;
    const key = await builtWith(PUBLIC_KEY);
    const { clawOrgTokenBox } = await import('../clawDevice');
    const typed = { path: 'p', clawOrg: 'org-a', org: ORG, token: TOKEN };
    await expect(clawOrgTokenBox(key!, typed, {})).rejects.toThrow(
      "doesn't know yet who is signed",
    );
    expect(device.signed).toEqual([]);
  });

  it('signs all of what is asked for, for this environment and request', async () => {
    const { clawSandboxAsk } = await import('../clawDevice');
    const hash = 'ab'.repeat(32);
    device.approved = false;
    expect(await clawSandboxAsk({ environment: 'acme-web', requestId: 'req-1', hash }, {})).toEqual(
      { hash, deviceSignature: 'TEST-ONLY-signature' },
    );
    expect(device.signed).toEqual([
      { op: 'sandbox-ask', path: 'sandbox-ask/acme-web/req-1', hash },
    ]);
    expect(device.ensured).toBe(1);
  });

  it("signs and sends nothing for a value that is not this host's token, and does not repeat it", async () => {
    const key = await builtWith(PUBLIC_KEY);
    const { clawOrgTokenBox } = await import('../clawDevice');
    const wrong = `ghp_${'TESTONLY'.repeat(5)}`;
    const failed = await clawOrgTokenBox(
      key!,
      { path: 'p', clawOrg: 'org-a', org: ORG, token: wrong },
      {},
    ).catch((err: Error) => err.message);
    expect(failed).toContain(ORG);
    expect(failed).not.toContain(wrong);
    expect(device.signed).toEqual([]);
  });
});
