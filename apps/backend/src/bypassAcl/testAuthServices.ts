import { AccessType, AuthProvider, ChannelRole, OrgRole, ProjectType, WorkspaceRole } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { UserService } from '@/services/userService';
import { completeLogin } from '@/services/loginCompletionService';
import { TestAuthSeeder } from '@/controllers/testAuthSeeder';
import { ContractError } from '@/framework/api';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { asService, asSystem, inWorkspace } from './base';

// Test-only scopes for the test login and test fixture routes (controllers/testAuthController.ts,
// controllers/testFixturesController.ts). Each step uses the scope the matching real login step uses.

const prisma = DatabaseClient.getInstance();

/**
 * These operations exist only for the test login and test fixture routes. They refuse to run
 * unless those routes are mounted (same condition as the `test` group in api/routes.ts), so a stray
 * import into production code cannot use them. scripts/validate-no-acl-bypass.sh also fails the
 * build if anything other than the two test controllers imports this file.
 */
function assertTestAuthEnabled(): void {
  if (!(config.isTestEnv || (config.enableDevAuth && config.env === 'development'))) {
    throw new Error('test-auth operations are only available in the test environment or with dev auth in development');
  }
}

export interface TestLoginUserData {
  googleId: string;
  email: string;
  name: string;
  picture: string;
  role?: 'admin' | 'user';
}

/**
 * Finds the shared test org and its primary workspace by name. Runs before any workspace is known,
 * as system, like email login's member lookup by email.
 */
export function findTestOrgAndWorkspaceByNameData(
  orgName: string,
  secondaryWorkspaceName: string,
): Promise<{ orgId: string; workspaceId: string } | null> {
  assertTestAuthEnabled();
  return asSystem(
    ['Organization', 'Workspace'],
    'test login: find the shared test org and workspace by name, before any workspace is known',
    async () => {
      const existingOrg = await prisma.organization.findUnique({ where: { name: orgName } });
      if (!existingOrg) return null;
      const existingWorkspace = await prisma.workspace.findFirst({
        where: { orgId: existingOrg.orgId, name: { not: secondaryWorkspaceName } },
      });
      return existingWorkspace ? { orgId: existingOrg.orgId, workspaceId: existingWorkspace.id } : null;
    },
  );
}

/** Finds the secondary test workspace by name, from outside it (the caller is scoped to the primary one). */
export async function findSecondaryTestWorkspaceIdData(orgId: string, name: string): Promise<string | null> {
  assertTestAuthEnabled();
  const existing = await asSystem(
    ['Workspace'],
    'test login: find the secondary test workspace by name, from outside it',
    async () => await prisma.workspace.findFirst({ where: { orgId, name } }),
  );
  return existing?.id ?? null;
}

/** Creates the secondary test workspace as the user in their current workspace, like the createWorkspace route. */
export async function createSecondaryTestWorkspaceAsUserData(
  creator: { id: string; providerUserId: string; email: string; name: string; picture?: string | null; authProvider: AuthProvider },
  currentWorkspaceId: string,
  name: string,
): Promise<string> {
  assertTestAuthEnabled();
  const result = await inWorkspace(
    ['OrgMember'],
    'test login: create the secondary test workspace as the user, like the createWorkspace route',
    { userId: creator.id, workspaceId: currentWorkspaceId },
    async () => await new UserService().createWorkspaceInOrg(
      {
        userId: creator.id,
        providerUserId: creator.providerUserId,
        email: creator.email,
        name: creator.name,
        picture: creator.picture,
        authProvider: creator.authProvider,
      },
      name,
    ),
  );
  return result.workspace.id as string;
}

/**
 * Later test logins: loads the test org and workspace, and creates or loads the member and user in it.
 * The workspace is known, so like login-workspace it all runs in that workspace.
 */
export function loadOrCreateTestUserInWorkspaceData(
  orgId: string,
  workspaceId: string,
  testUserData: TestLoginUserData,
  requestId: string,
): Promise<{ organization: any; workspace: any; user: any; isNewUser: boolean }> {
  assertTestAuthEnabled();
  return asService(
    ['Organization', 'Workspace', 'OrgMember', 'User'],
    'test login: load the test org and workspace, and create or load the member and user in it',
    'test-login',
    workspaceId,
    async () => {
      // Subsequent test logins: reuse existing org + workspace, reuse user if it already exists
      logger.info(`[${requestId}] Subsequent test login - adding user to existing org/workspace: ${testUserData.email}`);

      const organization = await prisma.organization.findUnique({ where: { orgId } });
      const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });

      // Fetch existing orgMember by email
      let orgMember = await prisma.orgMember.findUnique({
        where: { email: testUserData.email },
        select: { memberId: true },
      });

      // Create OrgMember if it doesn't exist
      if (!orgMember) {
        orgMember = await prisma.orgMember.create({
          data: { orgId, email: testUserData.email, role: OrgRole.MEMBER },
          select: { memberId: true },
        });
      }

      // Create user in the existing workspace (or reuse if already exists)
      const existingUser = await prisma.user.findFirst({
        where: { email: testUserData.email, workspaceId },
      });
      if (existingUser) {
        return { organization, workspace, user: existingUser, isNewUser: false };
      }
      const user = await prisma.user.create({
        data: {
          providerUserId: testUserData.googleId,
          email: testUserData.email,
          name: testUserData.name,
          picture: testUserData.picture,
          authProvider: AuthProvider.GOOGLE,
          workspace: { connect: { id: workspaceId } },
          // Admin test users must be real workspace admins so suites can
          // exercise OWNER/ADMIN-gated routes (e.g. workspace Desk mailbox).
          role: testUserData.role === 'admin' ? WorkspaceRole.ADMIN : WorkspaceRole.MEMBER,
          orgMember: { connect: { memberId: orgMember.memberId } },
        },
      });
      return { organization, workspace, user, isNewUser: true };
    },
  );
}

/** Loads the secondary workspace and creates or loads the user's row in it, in that workspace. */
export function loadOrCreateTestUserInSecondaryWorkspaceData(
  secondaryWorkspaceId: string,
  testUserData: TestLoginUserData,
): Promise<{ workspace: any; user: any; isNewUser: boolean }> {
  assertTestAuthEnabled();
  return asService(
    ['Workspace', 'User'],
    'test login: load the secondary workspace and create or load the user in it',
    'test-login',
    secondaryWorkspaceId,
    async () => {
      const workspace = await prisma.workspace.findUnique({ where: { id: secondaryWorkspaceId } });
      const existingSecondaryUser = await prisma.user.findFirst({
        where: { email: testUserData.email, workspaceId: secondaryWorkspaceId },
      });
      if (existingSecondaryUser) {
        return { workspace, user: existingSecondaryUser, isNewUser: false };
      }
      const user = await prisma.user.create({
        data: {
          providerUserId: testUserData.googleId,
          email: testUserData.email,
          name: testUserData.name,
          picture: testUserData.picture,
          authProvider: AuthProvider.GOOGLE,
          workspace: { connect: { id: secondaryWorkspaceId } },
          role: WorkspaceRole.MEMBER,
          orgMember: { connect: { email: testUserData.email } },
        },
      });
      return { workspace, user, isNewUser: true };
    },
  );
}

/**
 * Test-only setup in the workspace being logged into (DM project, sandbox fixtures, admin grants),
 * then returns the org member the session is issued for.
 */
export function runTestLoginSetupData(args: {
  organization: any;
  workspace: any;
  user: any;
  isNewUser: boolean;
  setAsNewUser: boolean | undefined;
  grantAdminAccess: boolean;
  requestId: string;
}) {
  assertTestAuthEnabled();
  const { organization, workspace, user, isNewUser, setAsNewUser, grantAdminAccess, requestId } = args;
  return asService(
    ['Project', 'Resource', 'ResourceAccess', 'OrgMember'],
    'test login: test-only setup in the workspace being logged into',
    'test-login',
    workspace.id,
    async () => {
      // Ensure the per-workspace "DM" project exists (normally created during org
      // onboarding); without it POST /api/users/me/dms 500s for pre-existing test workspaces.
      // createMany+skipDuplicates is a single INSERT ... ON CONFLICT DO NOTHING, so concurrent
      // test logins can't race each other into a P2002 (upsert is not atomic here).
      await prisma.project.createMany({
        data: {
          name: 'Direct Messages',
          code: 'DM',
          description: 'DM project (test-auth)',
          workspaceId: workspace.id,
          type: ProjectType.DM,
          createdBy: user.id,
        },
        skipDuplicates: true,
      });

      logger.info(`[${requestId}] Org ${organization.orgId}, workspace ${workspace.id}, user ${user.id} (dbIsNew: ${isNewUser}, effectiveIsNew: ${setAsNewUser ?? isNewUser})`);

      if (config.isSandboxTestMode) {
        await TestAuthSeeder.seedWorkspaceFixtures(workspace.id, user.id, requestId);
      }

      if (grantAdminAccess) {
        try {
          // Grant admin access to all resources for comprehensive testing
          const essentialResources = [
            { name: 'TICKETS', description: 'Ticket management endpoints' },
            { name: 'KNOWLEDGE-BASE', description: 'Knowledge base management' },
            { name: 'ANALYTICS', description: 'Analytics and reporting' },
            { name: 'USER-GROUPS', description: 'User group management' },
            { name: 'LISTPROJECTS', description: 'Project list view' },
            { name: 'USERS', description: 'User management endpoints' },
            { name: 'FORMS', description: 'Form management' },
            { name: 'SUPPORT', description: 'Support ticket management' },
            { name: 'PROJECTS', description: 'Project board management' },
            { name: 'WORKSPACE', description: 'Workspace management access' },
            { name: 'ORGANIZATIONS', description: 'Organization management access' },
          ];

          for (const resourceData of essentialResources) {
            const existingResource = await prisma.resource.findUnique({ where: { name: resourceData.name } });
            if (!existingResource) {
              await prisma.resource.create({ data: resourceData });
              logger.info(`[${requestId}] Created essential resource: ${resourceData.name}`);
            }
          }

          const resources = await prisma.resource.findMany();
          for (const resource of resources) {
            const existingAccess = await prisma.resourceAccess.findFirst({
              where: { userId: user.id, resourceId: resource.id },
            });
            if (!existingAccess) {
              await prisma.resourceAccess.create({
                data: {
                  userId: user.id,
                  resourceId: resource.id,
                  workspaceId: user.workspaceId,
                  accessType: AccessType.ADMIN,
                },
              });
              logger.info(`[${requestId}] Granted ADMIN access to resource ${resource.name} for user ${user.email}`);
            } else if (existingAccess.accessType !== AccessType.ADMIN) {
              await prisma.resourceAccess.update({
                where: { id: existingAccess.id },
                data: { accessType: AccessType.ADMIN },
              });
              logger.info(`[${requestId}] Updated access to ADMIN for resource ${resource.name} for user ${user.email}`);
            }
          }
        } catch (orgError) {
          if (orgError instanceof ContractError) throw orgError;
          logger.error(`[${requestId}] Failed to add user to default organization or grant admin access:`, orgError);
        }
      }

      // Email is globally unique in orgMember, single lookup is sufficient
      const member = await prisma.orgMember.findUnique({ where: { email: user.email } });
      if (!member) {
        throw new Error(`User ${user.email} is not a member of any organization`);
      }
      return member;
    },
  );
}

/** Issues the session for the resolved test user, in their workspace, like email login's completeLogin. */
export function completeTestLoginData(
  input: Parameters<typeof completeLogin>[0],
  reply: Parameters<typeof completeLogin>[1],
  options: Parameters<typeof completeLogin>[2],
  scope: { userId: string; workspaceId: string },
) {
  assertTestAuthEnabled();
  return inWorkspace(
    ['AuthSession', 'User'],
    'test login: issue the session for the resolved test user',
    scope,
    async () => await completeLogin(input, reply, options),
  );
}

const channelParticipantRepository = new ChannelParticipantRepository();

/**
 * Test fixture: adds participants to a channel without the UI, in the channel's workspace, through
 * the same repository call createChannel uses.
 */
export function addTestChannelParticipantsData(channelId: string, workspaceId: string, emails: string[]) {
  assertTestAuthEnabled();
  return asService(
    ['Channel', 'User', 'ChannelParticipant', 'ChannelUserStatus', 'ChannelStats'],
    'test fixture: add participants to a channel without the UI, in the channel\'s workspace',
    'test-fixture',
    workspaceId,
    async () => {
      const channel = await prisma.channel.findUnique({ where: { id: channelId } });
      if (!channel) {
        throw new ContractError(404, { error: 'Channel not found', message: `No channel with id ${channelId}` });
      }

      // Email is not unique on User (one row per workspace), so scope the
      // lookup to the channel's workspace and resolve everyone up front.
      const channelUsers = await prisma.user.findMany({
        where: { email: { in: emails }, workspaceId: channel.workspaceId },
        select: { id: true, email: true },
      });

      const found = new Set(channelUsers.map((u) => u.email));
      const missing = emails.filter((email) => !found.has(email));
      if (missing.length > 0) {
        throw new ContractError(400, {
          error: 'Unknown user email(s)',
          message: `Not found in workspace ${channel.workspaceId}: ${missing.join(', ')}`,
        });
      }

      for (const user of channelUsers) {
        await channelParticipantRepository.addParticipant(channelId, user.id, ChannelRole.MEMBER);
      }
      return channelUsers;
    },
  );
}
