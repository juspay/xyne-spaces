import { AuthProvider } from '@xyne/shared';
import { api } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { UserService } from '@/services/userService';
import { authSessionService, AuthSessionRevokeReason } from '@/services/authSessionService';
import { deviceKeyRequiredAnswer } from '@/services/loginCompletionService';
import { readWorkspaceJwt } from '@/services/accessTokenService';
import {
  completeTestLoginData,
  createSecondaryTestWorkspaceAsUserData,
  findSecondaryTestWorkspaceIdData,
  findTestOrgAndWorkspaceByNameData,
  loadOrCreateTestUserInSecondaryWorkspaceData,
  loadOrCreateTestUserInWorkspaceData,
  runTestLoginSetupData,
} from '@/bypassAcl/testAuthServices';
import { ContractError, controller } from '@/framework/api';

interface TestUserData {
  googleId: string;
  email: string;
  name: string;
  picture: string;
  // Logical role for test setup (resource grants, workspace role). 'admin' is
  // persisted as WorkspaceRole.ADMIN; org membership stays OrgRole.MEMBER.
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
        const existing = await findSecondaryTestWorkspaceIdData(
          TestAuthController.testOrgId!,
          TestAuthController.SECONDARY_WORKSPACE_NAME,
        );
        if (existing) return existing;

        logger.info(`[${requestId}] Creating secondary test workspace via ${creator.email}`);
        return await createSecondaryTestWorkspaceAsUserData(
          creator,
          TestAuthController.testWorkspaceId!,
          TestAuthController.SECONDARY_WORKSPACE_NAME,
        );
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

      // Mirrors the real login, step by step (scopes live in bypassAcl/testAuthServices.ts):
      // 1. Before any workspace is known, the shared test org and workspace are found by name.
      if (!TestAuthController.testOrgId) {
        const existing = await findTestOrgAndWorkspaceByNameData('Test Org', TestAuthController.SECONDARY_WORKSPACE_NAME);
        if (existing) {
          TestAuthController.testOrgId = existing.orgId;
          TestAuthController.testWorkspaceId = existing.workspaceId;
          logger.info(`[${requestId}] Recovered test org/workspace IDs from DB after restart`);
        }
      }

      if (!TestAuthController.testOrgId) {
        // 2a. First login: the same call the create-org signup route makes (it scopes itself).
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
        // 2b. Later logins: the workspace is known, so like login-workspace everything runs in it.
        ({ organization, workspace, user, isNewUser } = await loadOrCreateTestUserInWorkspaceData(
          TestAuthController.testOrgId,
          TestAuthController.testWorkspaceId!,
          testUserData,
          requestId,
        ));
      }

      if (useSecondaryWorkspace) {
        // The user now has an org membership and a primary-workspace row; give them a
        // separate row in the secondary workspace and issue the session for that one.
        const secondaryWorkspaceId = await this.ensureSecondaryWorkspace(user, requestId);
        ({ workspace, user, isNewUser } = await loadOrCreateTestUserInSecondaryWorkspaceData(secondaryWorkspaceId, testUserData));
      }

      // 3. Test-only setup in the workspace being logged into, then the member the session is for.
      // Grant admin access either when the resolved test user has admin role, or when an
      // explicit isAdmin flag was passed in (matches main's body/query toggle).
      const orgMember = await runTestLoginSetupData({
        organization,
        workspace,
        user,
        isNewUser,
        setAsNewUser,
        grantAdminAccess: testUserData.role === 'admin' || isAdminFlag,
        requestId,
      });
      const effectiveIsNewUser = setAsNewUser ?? isNewUser;

      // Auth session (xs) + workspace JWT cookie + last-workspace pointer, exactly like a real
      // login. Test traffic runs over http, so the cookies are not marked secure.
      logger.info(`[${requestId}] Creating test auth session`);
      const { sessionId } = await completeTestLoginData(
        input,
        reply,
        {
          user: { ...user, picture: testUserData.picture ?? user.picture, orgMemberId: orgMember.memberId },
          orgId: orgMember.orgId,
          loginMethod: 'TEST',
          cookieOptions: { secure: false, sameSite: 'strict' },
        },
        { userId: user.id, workspaceId: user.workspaceId },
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
