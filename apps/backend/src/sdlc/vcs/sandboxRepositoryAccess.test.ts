// What Spaces tells a run's sandbox about a repository: where it is cloned from, its base
// branch, and the commit name and email. Never the repository's stored token.
//
// @xyne/shared ships as ESM dist/, which this CJS jest setup cannot load, so it is mocked
// (as sdlcMembershipRows.test.ts does). The other mocks stand in for the database and for
// modules that only exist to reach it.
jest.mock('@xyne/shared', () => ({
  ACLAuditEventType: {},
  ACLAuditTargetType: {},
  SDLC_GITHUB_HOST: 'github.com',
  SDLC_VCS_PROVIDERS: ['GITHUB', 'BITBUCKET_SERVER'],
  sdlcTokenSchemaFor: jest.fn(),
}));
jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: () => ({}) } }));
jest.mock('@/bypassAcl/rowLockServices', () => ({}));
jest.mock('@/bypassAcl/transactions/SdlcVcsService', () => ({}));
jest.mock('../sdlcProjectAccess', () => ({ requireSdlcProjectAccess: jest.fn() }));
const findSdlcMembershipForActor = jest.fn();
jest.mock('../sdlcChannelMembership', () => ({
  findSdlcMembershipForActor: (...args: unknown[]) => findSdlcMembershipForActor(...args),
}));

import type { PrismaClient } from '@prisma/client';
import { SdlcVcsService } from './SdlcVcsService';
import type { StoredSdlcVcsCredential } from './SdlcVcsCredentialStore';

// made up
const TOKEN = 'TEST-ONLY-stored-token-0123456789';

const repoRow = {
  id: 'repo-1',
  workspaceId: 'ws-1',
  projectId: 'project-1',
  name: 'app',
  url: 'https://github.com/acme/app',
  canonicalUrl: 'https://github.com/acme/app',
  vcsCredentialId: 'cred-1',
  baseBranch: ['main'],
  accessCapabilities: [{ capability: 'READ_REPOSITORY', state: 'PROVEN' }],
};

const storedCredential = (over: Partial<StoredSdlcVcsCredential> = {}): StoredSdlcVcsCredential => ({
  id: 'cred-1',
  workspaceId: 'ws-1',
  provider: 'GITHUB',
  name: 'acme token',
  host: 'github.com',
  status: 'CONNECTED',
  token: TOKEN,
  revision: 3,
  identityLogin: 'acme-login',
  accountName: 'Acme Committer',
  accountEmail: 'committer@example.test',
  validationStatus: 'VALID',
  validatedAt: null,
  validationErrorCode: null,
  validationErrorMessage: null,
  createdBy: 'user-0',
  updatedBy: 'user-0',
  disconnectedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

function service(credential: StoredSdlcVcsCredential | null, repo: typeof repoRow | null = repoRow) {
  const prisma = {
    repo: { findUnique: jest.fn(async () => repo), findFirst: jest.fn(async () => repo) },
  } as unknown as PrismaClient;
  const vcs = new SdlcVcsService(prisma);
  jest.spyOn(vcs.credentialStore, 'find').mockResolvedValue(credential);
  return vcs;
}

const binding = { repoId: 'repo-1', workspaceId: 'ws-1', actorUserId: 'user-1' };

beforeEach(() => {
  findSdlcMembershipForActor.mockReset();
  findSdlcMembershipForActor.mockResolvedValue({ id: 'membership-1' });
});

describe('SdlcVcsService.sandboxRepositoryAccess', () => {
  it('returns the clone address, base branch and commit identity, and nothing of the stored token', async () => {
    const result = await service(storedCredential()).sandboxRepositoryAccess(binding);

    expect(result).toEqual({
      repository: { name: 'app', cloneUrl: 'https://github.com/acme/app.git', baseBranch: 'main' },
      identity: { name: 'Acme Committer', email: 'committer@example.test' },
    });
    const everything = JSON.stringify(result);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain(Buffer.from(TOKEN).toString('base64'));
    expect(everything).not.toContain('acme-login');
    expect(Object.keys(result).sort()).toEqual(['identity', 'repository']);
  });

  it('returns no identity for a repository with no stored credential', async () => {
    const result = await service(null).sandboxRepositoryAccess(binding);
    expect(result).toEqual({
      repository: { name: 'app', cloneUrl: 'https://github.com/acme/app.git', baseBranch: 'main' },
      identity: null,
    });
  });

  it('refuses someone who is not a member of the repository', async () => {
    findSdlcMembershipForActor.mockResolvedValue(null);
    await expect(service(storedCredential()).sandboxRepositoryAccess(binding)).rejects.toMatchObject({
      message: 'You are not a member of this repository',
      statusCode: 403,
    });
  });

  it('refuses a repository of another workspace as not found', async () => {
    await expect(
      service(storedCredential()).sandboxRepositoryAccess({ ...binding, workspaceId: 'ws-other' })
    ).rejects.toMatchObject({ message: 'SDLC repository not found', statusCode: 404 });
  });

  it('refuses an unknown repository', async () => {
    await expect(service(storedCredential(), null).sandboxRepositoryAccess(binding)).rejects.toMatchObject({
      message: 'SDLC repository not found',
      statusCode: 404,
    });
  });

  it('has no way left to build a git login for a sandbox', () => {
    const vcs = service(storedCredential()) as unknown as Record<string, unknown>;
    expect(vcs['bootstrapSandboxCredential']).toBeUndefined();
    const adapter = (vcs as unknown as { adapter(provider: string, host: string): Record<string, unknown> }).adapter('GITHUB', 'github.com');
    expect(adapter['buildGitAuthentication']).toBeUndefined();
  });
});
