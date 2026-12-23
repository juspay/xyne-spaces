// claw-auth and the change push are stand-ins: every answer here is made up by the test.
jest.mock('@/services/clawSandboxProfilesService', () => ({
  isClawAdminUser: jest.fn(),
  listClawSandboxProfiles: jest.fn(),
  setClawSandboxProfileEnabled: jest.fn(),
}));
jest.mock('./sdlcResourceChanged', () => ({ notifySdlcResourceChanged: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import type { Db } from '@/database/db';
import {
  isClawAdminUser,
  listClawSandboxProfiles,
  setClawSandboxProfileEnabled,
  type ClawSandboxProfile,
} from '@/services/clawSandboxProfilesService';
import { AppError } from '@/middleware/errorHandler';
import {
  canEditProfile,
  listSandboxProfiles,
  setSandboxProfileEnabled,
} from './sdlcSandboxProfiles';
import { notifySdlcResourceChanged } from './sdlcResourceChanged';

const clawAdmin = isClawAdminUser as jest.MockedFunction<typeof isClawAdminUser>;
const listed = listClawSandboxProfiles as jest.MockedFunction<typeof listClawSandboxProfiles>;
const switched = setClawSandboxProfileEnabled as jest.MockedFunction<
  typeof setClawSandboxProfileEnabled
>;

// Nothing here reads Spaces' database: who may switch is claw-auth's word alone.
const db = new Proxy({} as Db, {
  get: (_target, table) => {
    throw new Error(`TEST ONLY: the database was read (${String(table)})`);
  },
});

const actor = { userId: 'person-1', workspaceId: 'ws-1' };

const profile = (over: Partial<ClawSandboxProfile> = {}): ClawSandboxProfile => ({
  key: 'acme-web',
  config: {
    slug: 'acme-web',
    name: 'Acme web',
    description: '',
    repoUrl: 'https://github.example/acme/web.git',
    defaultBranch: 'main',
    workDir: '/workspace',
    template: 'base',
    steps: [{ type: 'run', label: 'install', cmd: 'true' }],
  } as unknown as ClawSandboxProfile['config'],
  enabled: true,
  builtIn: false,
  workspaceId: 'ws-1',
  // made by this person, in a hub they admin: that no longer counts
  createdByUserId: 'person-1',
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  listed.mockResolvedValue([profile()]);
});

describe('canEditProfile', () => {
  it('is a Claw org admin’s, for a built-in or this workspace’s own profile', () => {
    const roles = { clawAdmin: true };
    expect(canEditProfile(roles, actor, profile())).toBe(true);
    expect(canEditProfile(roles, actor, profile({ builtIn: true, workspaceId: null }))).toBe(true);
    expect(canEditProfile(roles, actor, profile({ workspaceId: 'ws-2' }))).toBe(false);
  });

  it('is nobody else’s: not the profile’s creator, not an SDLC admin, not a hub admin', () => {
    const roles = { clawAdmin: false };
    expect(canEditProfile(roles, actor, profile())).toBe(false);
    expect(canEditProfile(roles, actor, profile({ builtIn: true, workspaceId: null }))).toBe(false);
  });
});

describe('listSandboxProfiles', () => {
  it('asks claw-auth about the person in this workspace, and offers the switch to an org admin', async () => {
    clawAdmin.mockResolvedValue(true);
    const list = await listSandboxProfiles(db, actor);
    expect(clawAdmin).toHaveBeenCalledWith('person-1', 'ws-1');
    expect(list.profiles[0]).toMatchObject({ key: 'acme-web', canEdit: true });
    expect(list.profiles[0]?.config.steps).toHaveLength(1);
  });

  it('offers no switch and no setup commands to anyone claw-auth says is no org admin', async () => {
    clawAdmin.mockResolvedValue(false);
    const list = await listSandboxProfiles(db, actor);
    expect(list.profiles[0]).toMatchObject({ key: 'acme-web', canEdit: false });
    expect(list.profiles[0]?.config.steps).toEqual([]);
  });
});

describe('setSandboxProfileEnabled', () => {
  const PROOF = 'TEST-ONLY-proof';
  beforeEach(() => {
    switched.mockReset().mockResolvedValue(undefined);
    (notifySdlcResourceChanged as jest.Mock).mockClear();
  });

  it('hands an org admin’s switch to claw-auth with their passkey, unchanged, and then tells the open pages', async () => {
    clawAdmin.mockResolvedValue(true);
    for (const enabled of [false, true]) {
      await setSandboxProfileEnabled(db, actor, 'acme-web', enabled, PROOF);
    }
    expect(switched.mock.calls).toEqual([
      ['acme-web', { enabled: false, workspaceId: 'ws-1', actorUserId: 'person-1' }, PROOF],
      ['acme-web', { enabled: true, workspaceId: 'ws-1', actorUserId: 'person-1' }, PROOF],
    ]);
    expect((notifySdlcResourceChanged as jest.Mock).mock.calls).toEqual([
      ['environments', { workspaceId: 'ws-1' }],
      ['environments', { workspaceId: 'ws-1' }],
    ]);
  });

  it('switches nothing without a passkey, not even for an org admin', async () => {
    clawAdmin.mockResolvedValue(true);
    for (const enabled of [false, true]) {
      for (const passkey of [undefined, '']) {
        await expect(
          setSandboxProfileEnabled(db, actor, 'acme-web', enabled, passkey)
        ).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('passkey') });
      }
    }
    expect(switched).not.toHaveBeenCalled();
    expect(notifySdlcResourceChanged).not.toHaveBeenCalled();
  });

  it('tells no page when claw-auth refuses the passkey, and says why', async () => {
    clawAdmin.mockResolvedValue(true);
    switched.mockRejectedValue(new AppError('challenge-wrong-action', 403));
    await expect(
      setSandboxProfileEnabled(db, actor, 'acme-web', true, PROOF)
    ).rejects.toMatchObject({ statusCode: 403, message: 'challenge-wrong-action' });
    expect(notifySdlcResourceChanged).not.toHaveBeenCalled();
  });

  it('refuses anyone else, the profile’s own creator included, and sends nothing on', async () => {
    clawAdmin.mockResolvedValue(false);
    await expect(
      setSandboxProfileEnabled(db, actor, 'acme-web', false, PROOF)
    ).rejects.toMatchObject({
      statusCode: 403,
      message: 'You cannot edit this sandbox profile',
    });
    expect(switched).not.toHaveBeenCalled();
    expect(notifySdlcResourceChanged).not.toHaveBeenCalled();
  });

  it('says a profile it does not list is missing, and sends nothing on', async () => {
    clawAdmin.mockResolvedValue(true);
    await expect(
      setSandboxProfileEnabled(db, actor, 'other-key', false, PROOF)
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(switched).not.toHaveBeenCalled();
  });
});
