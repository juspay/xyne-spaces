// claw-auth and the change push are stand-ins: every answer here is made up by the test.
jest.mock('@/services/clawSandboxProfilesService', () => ({
  isClawAdminUser: jest.fn(),
  listClawSandboxProfiles: jest.fn(),
  turnOffClawSandboxProfile: jest.fn(),
}));
jest.mock('./sdlcResourceChanged', () => ({ notifySdlcResourceChanged: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import type { Db } from '@/database/db';
import {
  isClawAdminUser,
  listClawSandboxProfiles,
  turnOffClawSandboxProfile,
  type ClawSandboxProfile,
} from '@/services/clawSandboxProfilesService';
import {
  canEditProfile,
  listSandboxProfiles,
  setSandboxProfileEnabled,
} from './sdlcSandboxProfiles';
import { notifySdlcResourceChanged } from './sdlcResourceChanged';

const clawAdmin = isClawAdminUser as jest.MockedFunction<typeof isClawAdminUser>;
const listed = listClawSandboxProfiles as jest.MockedFunction<typeof listClawSandboxProfiles>;
const turnOff = turnOffClawSandboxProfile as jest.MockedFunction<typeof turnOffClawSandboxProfile>;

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
  turnOff.mockResolvedValue();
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
  it('switches a profile off for a Claw org admin, naming them and the workspace to claw-auth', async () => {
    clawAdmin.mockResolvedValue(true);
    await setSandboxProfileEnabled(db, actor, 'acme-web', false);
    expect(clawAdmin).toHaveBeenCalledWith('person-1', 'ws-1');
    expect(turnOff).toHaveBeenCalledWith('acme-web', {
      workspaceId: 'ws-1',
      actorUserId: 'person-1',
    });
    expect(notifySdlcResourceChanged).toHaveBeenCalledWith('environments', {
      workspaceId: 'ws-1',
    });
  });

  it('refuses anyone else, the profile’s own creator included, and sends claw-auth no switch', async () => {
    clawAdmin.mockResolvedValue(false);
    await expect(setSandboxProfileEnabled(db, actor, 'acme-web', false)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(turnOff).not.toHaveBeenCalled();
    expect(notifySdlcResourceChanged).not.toHaveBeenCalled();
  });

  it('turns nothing on here, not even for an org admin: that takes their passkey', async () => {
    clawAdmin.mockResolvedValue(true);
    await expect(setSandboxProfileEnabled(db, actor, 'acme-web', true)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(turnOff).not.toHaveBeenCalled();
  });

  it('says a profile it does not list is missing', async () => {
    clawAdmin.mockResolvedValue(true);
    await expect(setSandboxProfileEnabled(db, actor, 'other-key', false)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(turnOff).not.toHaveBeenCalled();
  });
});
