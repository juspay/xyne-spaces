import { AccessType, AuthProvider, OrgRole, ProjectType, WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { UserService } from '@/services/userService';
import { authSessionService, AuthSessionRevokeReason } from '@/services/authSessionService';
import { completeLogin, deviceKeyRequiredAnswer } from '@/services/loginCompletionService';
import { readWorkspaceJwt } from '@/services/accessTokenService';
import { DatabaseClient } from '@/database/client';
import { asSystem, inWorkspace } from '@/bypassAcl/base';
import { TestAuthSeeder } from '@/controllers/testAuthSeeder';
import { ContractError, controller } from '@/framework/api';

interface TestUserData {
  googleId: string;
  email: string;
  name: string;
  picture: string;
  // Logical role for test setup (org membership, resource grants). NOT persisted to DB.
  // Optional because fixed/sandbox/dev paths don't carry an explicit role.
  role?: 'admin' | 'user';
}

/**
 * Test-only authentication endpoints that bypass Google OAuth.
 * @security NEVER expose in production!
 */
export class TestAuthController {
  private userService: UserService;
  private static readonly TEST_USER_EMAIL_REGEX = /^test-(user|admin)-email-(\d+)@xyne-test\.local$/;

  private static parseBooleanFlag(value: unknown): boolean | undefined {
    if (value === true || value === 'true') {
      return true;
    }

    if (value === false || value === 'false') {
      return false;
    }

    return undefined;
  }

  // Auto-incrementing user index — starts from timestamp to avoid collisions after server restart.
  private static userIndex = Date.now();

  // Shared org and workspace for all test users (created on first login)
  private static testOrgId: string | null = null;
  private static testWorkspaceId: string | null = null;

  // Optional second workspace in the same test org, for cross-workspace isolation tests.
  // Created lazily by the first `workspace=secondary` login; the promise dedupes
  // concurrent first logins from parallel Gauge workers.
  private static readonly SECONDARY_WORKSPACE_NAME = 'Test Workspace 2';
  private static secondaryWorkspaceId: Promise<string> | null = null;

  static generateTestUser(index: number, role: 'admin' | 'user' = 'user'): TestUserData {
    return {
      googleId: `test-${role}-id-${index}`,
      email: `test-${role}-email-${index}@xyne-test.local`,
      name: role === 'admin' ? `Test Admin ${index}` : `Test User ${index}`,
      picture: `https://ui-avatars.com/api/?name=${role === 'admin' ? 'Admin' : 'User'}+${index}&background=random`,
      role,
    };
  }

  /**
   * Returns the id of the secondary test workspace, creating it (owned by `creator`)
   * on first use. Recovers it by name after a server restart.
   */
  private ensureSecondaryWorkspace(
    creator: {
      id: string;
      providerUserId: string;
      email: string;
      name: string;
      picture?: string | null;
      authProvider: AuthProvider;
    },
    requestId: string,
  ): Promise<string> {
    if (!TestAuthController.secondaryWorkspaceId) {
      TestAuthController.secondaryWorkspaceId = (async () => {
        const db = DatabaseClient.getInstance();
        const existing = await db.workspace.findFirst({
          where: {
            orgId: TestAuthController.testOrgId!,
            name: TestAuthController.SECONDARY_WORKSPACE_NAME,
          },
        });
        if (existing) return existing.id;

        logger.info(`[${requestId}] Creating secondary test workspace via ${creator.email}`);
        const result = await this.userService.createWorkspaceInOrg(
          {
            userId: creator.id,
            providerUserId: creator.providerUserId,
            email: creator.email,
            name: creator.name,
            picture: creator.picture,
            authProvider: creator.authProvider,
          },
          TestAuthController.SECONDARY_WORKSPACE_NAME,
        );
        return result.workspace.id as string;
      })().catch((error: unknown) => {
        // Let the next login retry instead of caching the failure.
        TestAuthController.secondaryWorkspaceId = null;
        throw error;
      });
    }
    return TestAuthController.secondaryWorkspaceId;
  }

  static getTestUserByEmail(email: string): TestUserData | null {
    const match = email.match(TestAuthController.TEST_USER_EMAIL_REGEX);
    if (!match) {
      return null;
    }

    const role = match[1] as 'user' | 'admin';
    const index = Number(match[2]);

    return TestAuthController.generateTestUser(index, role);
  }

  constructor() {
    this.userService = new UserService();
  }

  private buildFixedTestUser(): TestUserData {
    const email = config.testAuth.email;
    const name = config.testAuth.name;

    return {
      googleId: `test-fixed-${email.replace(/[^a-zA-Z0-9]/g, '-')}`,
      email,
      name,
      picture: `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=random`,
    };
  }

  testLogin = controller(api.test.login, async (input, reply) => {
    const requestId = `TEST_LOGIN_${Date.now()}`;

    try {
      const enableDevAuth = config.enableDevAuth && config.env === 'development';
      if (!config.isTestEnv && !enableDevAuth) {
        logger.error(`[${requestId}] Test login attempted in non-test environment!`);
        throw new ContractError(403, {
          error: 'Forbidden',
          message: 'Test authentication is only available in test environment',
        });
      }

      const setAsNewUser = TestAuthController.parseBooleanFlag(
        input.query.setAsNewUser ?? input.body.setAsNewUser
      );
      const email = typeof input.query.email === 'string'
        ? input.query.email
        : typeof input.body.email === 'string'
          ? input.body.email
          : null;
      const isAdminFlag = input.body.isAdmin === true || input.query.isAdmin === 'true';
      const useSecondaryWorkspace =
        input.query.workspace === 'secondary' || input.body.workspace === 'secondary';
      let useFixedUser = input.query.fixed === 'true' || input.body.fixed === true;

      if (config.isSandboxTestMode) {
        useFixedUser = true;
      }

      logger.info(
        `[${requestId}] Test login initiated (email: ${email ?? 'auto'}, setAsNewUser: ${setAsNewUser ?? 'auto'}, fixed: ${useFixedUser})`
      );

      let testUserData: TestUserData;

      if (enableDevAuth && config.defaultAdminEmail) {
        const adminEmail = config.defaultAdminEmail;
        const emailUser = adminEmail.split('@')[0];
        const name = emailUser
          .split(/[.\-_]/)
          .map((part: string) => part.charAt(0).toUpperCase() + part.slice(1))
          .join(' ');
        testUserData = {
          googleId: `dev-admin-${adminEmail.replace(/[^a-zA-Z0-9]/g, '-')}`,
          email: adminEmail,
          name: name || 'Sandbox Admin',
          picture: 'https://ui-avatars.com/api/?name=Sandbox+Admin&background=random',
          role: 'admin',
        };
      } else if (email) {
        // Gauge automation path: derive role + index from a regex-matched email.
        const selectedTestUser = TestAuthController.getTestUserByEmail(email);

        if (!selectedTestUser) {
          throw new ContractError(400, {
            error: 'Invalid test user email',
            message: 'Email must use the format test-(user|admin)-email-{n}@xyne-test.local',
          });
        }

        testUserData = selectedTestUser;
      } else if (useFixedUser) {
        // Fixed test user (sandbox / explicit ?fixed=true).
        testUserData = this.buildFixedTestUser();
      } else {
        // Auto-generated incrementing user.
        TestAuthController.userIndex++;
        testUserData = TestAuthController.generateTestUser(TestAuthController.userIndex);
      }

      let organization: any;
      let workspace: any;
      let user: any;
      let isNewUser = true;
      const db = DatabaseClient.getInstance();

      // Test login runs before any session exists, so there is no workspace to scope by yet:
      // resolving (or creating) the test org, workspace, user and grants is system work.
      const orgMember = await asSystem(
        ['Organization', 'Workspace', 'OrgMember', 'User', 'Project', 'Resource', 'ResourceAccess'],
        'test login: resolve or create the shared test org, workspace and user before a session exists',
        async () => {
          // Recover org/workspace IDs from DB if lost after server restart
          if (!TestAuthController.testOrgId) {
            const existingOrg = await db.organization.findUnique({
              where: { name: 'Test Org' },
            });
            if (existingOrg) {
              const existingWorkspace = await db.workspace.findFirst({
                where: {
                  orgId: existingOrg.orgId,
                  name: { not: TestAuthController.SECONDARY_WORKSPACE_NAME },
                },
              });
              if (existingWorkspace) {
                TestAuthController.testOrgId = existingOrg.orgId;
                TestAuthController.testWorkspaceId = existingWorkspace.id;
                logger.info(`[${requestId}] Recovered test org/workspace IDs from DB after restart`);
              }
            }
          }

          if (!TestAuthController.testOrgId) {
            // First test login: create org + workspace + user
            logger.info(`[${requestId}] First test login - creating org, workspace, and user: ${testUserData.email}`);

            const result = await this.userService.createOrganizationWithUser(
              {
                providerUserId: testUserData.googleId,
                email: testUserData.email,
                name: testUserData.name,
                picture: testUserData.picture,
              },
              'Test Org',
              'Test Workspace',
              'GOOGLE',
            );

            organization = result.organization;
            workspace = result.workspace;
            user = result.workspaceUser;

            // Store org and workspace IDs for subsequent logins
            TestAuthController.testOrgId = organization.orgId;
            TestAuthController.testWorkspaceId = workspace.id;
          } else {
            // Subsequent test logins: reuse existing org + workspace, reuse user if it already exists
            logger.info(`[${requestId}] Subsequent test login - adding user to existing org/workspace: ${testUserData.email}`);

            organization = await db.organization.findUnique({
              where: { orgId: TestAuthController.testOrgId! },
            });
            workspace = await db.workspace.findUnique({
              where: { id: TestAuthController.testWorkspaceId! },
            });

            // Fetch existing orgMember by email
            let orgMember = await db.orgMember.findUnique({
              where: { email: testUserData.email },
              select: { memberId: true },
            });

            // Create OrgMember if it doesn't exist
            if (!orgMember) {
              orgMember = await db.orgMember.create({
                data: {
                  orgId: TestAuthController.testOrgId!,
                  email: testUserData.email,
                  role: OrgRole.MEMBER,
                },
                select: { memberId: true },
              });
            }

            // Create user in the existing workspace (or reuse if already exists)
            const existingUser = await db.user.findFirst({
              where: { email: testUserData.email, workspaceId: TestAuthController.testWorkspaceId! },
            });

            if (existingUser) {
              user = existingUser;
              isNewUser = false;
            } else {
              user = await db.user.create({
                data: {
                  providerUserId: testUserData.googleId,
                  email: testUserData.email,
                  name: testUserData.name,
                  picture: testUserData.picture,
                  authProvider: AuthProvider.GOOGLE,
                  workspace: { connect: { id: TestAuthController.testWorkspaceId! } },
                  role: WorkspaceRole.MEMBER,
                  orgMember: { connect: { memberId: orgMember.memberId } },
                },
              });
            }
          }

          if (useSecondaryWorkspace) {
            // The user now has an org membership and a primary-workspace row; give them a
            // separate row in the secondary workspace and issue the session for that one.
            const secondaryWorkspaceId = await this.ensureSecondaryWorkspace(user, requestId);
            workspace = await db.workspace.findUnique({ where: { id: secondaryWorkspaceId } });
            const existingSecondaryUser = await db.user.findFirst({
              where: { email: testUserData.email, workspaceId: secondaryWorkspaceId },
            });
            if (existingSecondaryUser) {
              user = existingSecondaryUser;
              isNewUser = false;
            } else {
              user = await db.user.create({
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
              isNewUser = true;
            }
          }

          // Ensure the per-workspace "DM" project exists (normally created during org
          // onboarding); without it POST /api/users/me/dms 500s for pre-existing test workspaces.
          // createMany+skipDuplicates is a single INSERT ... ON CONFLICT DO NOTHING, so concurrent
          // test logins can't race each other into a P2002 (upsert is not atomic here).
          await db.project.createMany({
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

          // Grant admin access either when the resolved test user has admin role, or when an
          // explicit isAdmin flag was passed in (matches main's body/query toggle).
          const grantAdminAccess = testUserData.role === 'admin' || isAdminFlag;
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
                const existingResource = await db.resource.findUnique({
                  where: { name: resourceData.name },
                });

                if (!existingResource) {
                  await db.resource.create({
                    data: resourceData,
                  });
                  logger.info(`[${requestId}] Created essential resource: ${resourceData.name}`);
                }
              }

              const resources = await db.resource.findMany();
              for (const resource of resources) {
                const existingAccess = await db.resourceAccess.findFirst({
                  where: {
                    userId: user.id,
                    resourceId: resource.id,
                  },
                });

                if (!existingAccess) {
                  await db.resourceAccess.create({
                    data: {
                      userId: user.id,
                      resourceId: resource.id,
                      workspaceId: user.workspaceId,
                      accessType: AccessType.ADMIN,
                    },
                  });
                  logger.info(`[${requestId}] Granted ADMIN access to resource ${resource.name} for user ${user.email}`);
                } else if (existingAccess.accessType !== AccessType.ADMIN) {
                  await db.resourceAccess.update({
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
          const member = await db.orgMember.findUnique({
            where: { email: user.email },
          });
          if (!member) {
            throw new Error(`User ${user.email} is not a member of any organization`);
          }
          return member;
        },
      );
      const effectiveIsNewUser = setAsNewUser ?? isNewUser;

      // Auth session (xs) + workspace JWT cookie + last-workspace pointer, exactly like a real
      // login. Test traffic runs over http, so the cookies are not marked secure.
      logger.info(`[${requestId}] Creating test auth session`);
      const { sessionId } = await inWorkspace(
        ['AuthSession', 'User'],
        'test login: issue the session for the resolved test user',
        { userId: user.id, workspaceId: user.workspaceId },
        async () => await completeLogin(input, reply, {
          user: { ...user, picture: testUserData.picture ?? user.picture, orgMemberId: orgMember.memberId },
          orgId: orgMember.orgId,
          loginMethod: 'TEST',
          cookieOptions: { secure: false, sameSite: 'strict' },
        }),
      );

      const cookieOptions = {
        httpOnly: true,
        secure: false,
        sameSite: 'strict' as const,
        path: '/',
      };

      reply.cookie('xyne_session', sessionId, {
        ...cookieOptions,
        maxAge: config.session.expiryDays * 24 * 60 * 60 * 1000,
      });

      if (effectiveIsNewUser) {
        reply.cookie('is_new_user', 'true', {
          httpOnly: false,
          secure: false,
          sameSite: 'strict',
          path: '/',
          maxAge: config.session.expiryDays * 24 * 60 * 60 * 1000,
        });
      }

      logger.info(`[${requestId}] Test login successful for: ${user.email}`);

      return {
        success: true as const,
        message: 'Test login successful',
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          isNewUser: effectiveIsNewUser,
          workspaceId: user.workspaceId,
          role: user.role,
          orgRole: orgMember.role,
          memberId: orgMember.memberId,
        },
        sessionId,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const deviceKeyRefusal = deviceKeyRequiredAnswer(error);
      if (deviceKeyRefusal) throw new ContractError(deviceKeyRefusal.status, deviceKeyRefusal.body);
      logger.error(`[${requestId}] Test login failed:`, error);

      throw new ContractError(500, {
        error: 'Test login failed',
        message: 'Internal server error',
      });
    }
  });

  testLogout = controller(api.test.logout, async (input, reply) => {
    const requestId = `TEST_LOGOUT_${Date.now()}`;

    try {
      logger.info(`[${requestId}] Test logout initiated`);

      // Mirror the real logout: revoke the auth session (from the JWT's sid; xs is only sent
      // to /auth/refresh-session) and clear the cookies, otherwise the browser keeps a valid
      // xs and re-login sees stale data.
      const jwtRead = readWorkspaceJwt(input);
      const sessionId = jwtRead.status === 'valid' ? jwtRead.payload.sid : undefined;
      if (sessionId) {
        await authSessionService.revokeById(sessionId, AuthSessionRevokeReason.TEST_CLEANUP).catch((err: unknown) =>
          logger.warn(`[${requestId}] Session revoke failed: ${err instanceof Error ? err.message : String(err)}`)
        );
      }
      await authSessionService.revokeOnLogout(input, reply, { sessionId });

      // Clear all workspace-scoped token cookies
      for (const cookieName of Object.keys(input.cookies || {})) {
        if (cookieName.startsWith('xyne_ws_') && cookieName.endsWith('_token')) {
          reply.clearCookie(cookieName, { path: '/' });
        }
      }
      reply.clearCookie('xyne_last_workspace', { path: '/' });
      reply.clearCookie('xyne_session', { path: '/' });
      reply.clearCookie('is_new_user', { path: '/' });

      return {
        success: true as const,
        message: 'Test logout successful',
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`[${requestId}] Test logout failed:`, error);

      throw new ContractError(500, {
        error: 'Test logout failed',
        message: 'Internal server error',
      });
    }
  });
}
