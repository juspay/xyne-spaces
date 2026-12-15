import crypto from 'crypto';
import { AuthProvider } from '@xyne/shared';
import { api } from '@xyne/spec';
import { signPendingAuthToken } from '@/utils/pendingAuthToken';
import { authSessionService, AuthSessionRevokeReason } from '../services/authSessionService';
import { completeLogin, deviceKeyRequiredAnswer } from '../services/loginCompletionService';
import { UserService } from '../services/userService';
import {
  hashPassword,
  validatePasswordComplexity,
  generateSixDigitCode,
  verifyEmailPassword,
  DUMMY_PASSWORD_HASH,
} from '../utils/passwordUtils';
import { DatabaseClient } from '@/database/client';
import { asSystem, inWorkspace } from '@/bypassAcl/base';
import { config } from '@/config/env';
import {
  EMAIL_DOMAIN_NOT_ALLOWED_ERROR,
  EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE,
  isEmailDomainAllowed,
} from '@/services/emailDomainPolicy';
import { emailService } from '@/services/email/factory';
import { redisService } from '@/services/redisService';
import { setPasswordHash, getPasswordHash } from '@/services/orgMemberCredentialService';
import '../types/express';
import { migrateLegacyIdentity } from '@/services/legacyIdentityMigrationHelper';
import { logger } from '@/utils/logger';
import { PENDING_AUTH_COOKIE } from '@/services/accessTokenService';
import { ContractError, controller } from '@/framework/api';

const authTag = (flowId: string): string => `[AUTH][flow=${flowId}]`;
const workspaceOutcome = (count: number): string =>
  count === 0 ? 'no_workspace' : count === 1 ? 'single_workspace' : 'multi_workspace';

interface ResetCodePayload {
  code: string;
}

interface LoginLimit {
  scope: 'email' | 'global';
  lockKey: string;
  attemptKey: string;
  maxFailedAttempts: number;
  windowSeconds: number;
  lockoutSeconds: number;
}

// Per-email stops guessing one account; the global limit stops spraying a few passwords across every account.
const loginLimits = (normalizedEmail: string): LoginLimit[] => [
  {
    scope: 'email',
    lockKey: `emaillogin:lock:${normalizedEmail}`,
    attemptKey: `emaillogin:attempts:${normalizedEmail}`,
    maxFailedAttempts: 5,
    windowSeconds: 5 * 60,
    lockoutSeconds: 5 * 60,
  },
  {
    scope: 'global',
    lockKey: 'emaillogin:lock:global',
    attemptKey: 'emaillogin:attempts:global',
    maxFailedAttempts: 20,
    windowSeconds: 60 * 60,
    lockoutSeconds: 60 * 60,
  },
];
const PASSWORD_RESET_REQUEST_MESSAGE = 'If an account exists, a reset code has been sent.';
const MAX_RESET_CODE_ATTEMPTS = 3;
const MAX_RESET_CODES_PER_DAY = 5;

const resetCodeMatches = (expected: string, presented: unknown): boolean => {
  if (typeof presented !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export class EmailAuthController {
  private userService: UserService;
  private prisma = DatabaseClient.getInstance();

  constructor() {
    this.userService = new UserService();
  }

  /**
   * Login with email + password
   * POST /v2/auth/email/login
   *
   * Verifies against the member's stored password hash. On success creates a session,
   * issues JWT + cookies, and returns workspace info identical to OAuth flow.
   */
  login = controller(api.authV2.emailLogin, async (input, reply) => {
    const flowId = crypto.randomUUID();
    const tag = (): string => authTag(flowId);

    try {
      logger.info(`${tag()} Email login received`);

      const { email, password, invitationId } = input.body;

      if (!email || !password) {
        logger.warn(`${tag()} Email login rejected (reason=missing_credentials)`);
        throw new ContractError(400, {
          error: 'Missing credentials',
          message: 'email and password are required',
        });
      }

      if (password.length > 128) {
        logger.warn(`${tag()} Email login rejected (reason=password_too_long)`);
        throw new ContractError(400, {
          error: 'Invalid credentials',
          message: 'Password must be 128 characters or fewer',
        });
      }

      const normalizedEmail = email.toLowerCase().trim();
      if (!isEmailDomainAllowed(normalizedEmail)) {
        logger.warn(`${tag()} Email login rejected (reason=email_domain_not_allowed)`);
        throw new ContractError(403, {
          error: EMAIL_DOMAIN_NOT_ALLOWED_ERROR,
          message: EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE,
        });
      }

      const redis = redisService.getClient();
      const limits = loginLimits(normalizedEmail);
      const [emailLimit, globalLimit] = limits;

      const rateLimited = (scope: LoginLimit['scope'], retryAfterSeconds: number): never => {
        logger.warn(`${tag()} Email login rejected (reason=rate_limited, scope=${scope})`);
        throw new ContractError(
          429,
          { error: 'Rate limited', message: 'Too many failed login attempts. Please try again later.' },
          undefined,
          retryAfterSeconds > 0 ? { 'Retry-After': retryAfterSeconds.toString() } : undefined,
        );
      };

      for (const limit of limits) {
        if (await redisService.get(limit.lockKey)) {
          return rateLimited(limit.scope, Math.max(await redis.ttl(limit.lockKey), 0));
        }
      }

      // Locks every limit that has reached its max; returns false when none has.
      const lockOutReached = async (atOrAbove: (attempts: number, max: number) => boolean): Promise<boolean> => {
        const reached = limits.filter((limit, i) => atOrAbove(attempts[i], limit.maxFailedAttempts));
        if (reached.length === 0) return false;
        await Promise.all(reached.map(limit => redisService.set(limit.lockKey, '1', limit.lockoutSeconds)));
        rateLimited(reached[0].scope, Math.max(...reached.map(limit => limit.lockoutSeconds)));
        return true;
      };

      // Count the attempt before checking the password: INCR is atomic, so a burst of
      // concurrent guesses can't all pass the lock check above before the counter moves.
      // A successful login takes it back off below.
      const attempts = await Promise.all(
        limits.map(async limit => {
          const count = await redis.incr(limit.attemptKey);
          if (count === 1) {
            await redis.expire(limit.attemptKey, limit.windowSeconds);
          }
          return count;
        }),
      );
      // Throws the 429 when this attempt is past the lock-out.
      await lockOutReached((count, max) => count > max);

      // Every failed attempt — unknown email, no password set, or wrong password —
      // ends here, so the attempt counter, the lockout and the response are identical
      // whichever it was, keeping registered and unregistered emails indistinguishable.
      const rejectLogin = async (): Promise<never> => {
        // Throws the 429 when this attempt reaches the lock-out; otherwise the 401 below.
        await lockOutReached((count, max) => count >= max);

        logger.warn(`${tag()} Email login rejected (reason=invalid_credentials)`);
        throw new ContractError(401, {
          error: 'Invalid credentials',
          message: 'Email or password is incorrect',
        });
      };

      // 1. Look up orgMember (the source of truth for email auth)
      // Before authentication there is no workspace or org to scope by; keyed by the unique email.
      const orgMember = await asSystem(
        ['OrgMember'],
        'email login: org-member lookup by the email being signed in with',
        async () => await this.prisma.orgMember.findUnique({ where: { email: normalizedEmail } }),
      );

      const storedHash = orgMember && !orgMember.leftAt
        ? await asSystem(
          ['OrgMemberCredential'],
          'email login: password-hash lookup for the org member found by email',
          async () => await getPasswordHash(orgMember.memberId),
        )
        : null;

      // 2. Verify the password. With no account (or no password on it) the check runs
      // against a dummy hash of the same form so the request takes as long as a real
      // wrong-password attempt, and the result is discarded.
      let isValid = false;
      if (storedHash) {
        isValid = await verifyEmailPassword(password, storedHash);
      } else {
        await verifyEmailPassword(password, DUMMY_PASSWORD_HASH);
      }

      if (!isValid || !orgMember) {
        return rejectLogin();
      }

      await migrateLegacyIdentity({
        email: normalizedEmail,
        authProvider: AuthProvider.EMAIL,
        providerUserId: `email-${normalizedEmail}`,
      });

      // SECURITY: if this email is already registered with an SSO provider
      // (Google/Microsoft), do not allow email+password login. Account linking is
      // intentionally unsupported (it enables account takeover) — mirrors the
      // provider-mismatch guard in the OAuth callbacks. This also blocks an SSO
      // user who set a password via the reset flow from bypassing SSO.
      const existingIdentity = await this.userService.findAuthIdentityByEmail(normalizedEmail);
      if (existingIdentity && existingIdentity.authProvider !== AuthProvider.EMAIL) {
        logger.warn(`${tag()} Email login rejected (reason=provider_mismatch, existingProvider=${existingIdentity.authProvider})`);
        throw new ContractError(403, {
          error: 'provider_mismatch',
          message: 'This account uses a different login method. Please continue with your original sign-in method.',
          existingProvider: existingIdentity.authProvider,
        });
      }

      logger.info(`${tag()} Email auth success for: ${normalizedEmail}`);

      // Password is correct — clear this email's state so a later network/DB failure doesn't
      // leave the user locked out. The global counter only drops this attempt: one
      // user's success must not wipe failures others have racked up.
      await Promise.all([
        redisService.del(emailLimit.attemptKey),
        redisService.del(emailLimit.lockKey),
        redis.decr(globalLimit.attemptKey),
      ]);

      // 3. Find user's active workspace(s)
      const workspaceUsers = await asSystem(
        ['User', 'Workspace'],
        'email login: the verified member\'s workspaces, before one is selected',
        async () => await this.prisma.user.findMany({
          where: { orgMemberId: orgMember.memberId, leftAt: null },
          orderBy: { createdAt: 'desc' },
          include: { workspace: true },
        }),
      );
      logger.info(`${tag()} User has ${workspaceUsers.length} workspace(s) before invitation check`);

      // Invitation handling is keyed only by an explicit invitationId from the
      // auth URL. Regular email login should not be diverted by unrelated
      // pending invitations for the same email.
      const normalizedInvitationId = typeof invitationId === 'string'
        ? invitationId.trim()
        : '';
      const pendingInvitation = normalizedInvitationId
        ? await asSystem(
          ['Invitation'],
          'email login: the pending invitation named in the auth URL, for the verified email',
          async () => await this.prisma.invitation.findFirst({
            where: {
              invitationId: normalizedInvitationId,
              email: normalizedEmail,
              acceptedAt: null,
              expiredAt: { gt: new Date() },
            },
          }),
        )
        : null;

      if (workspaceUsers.length === 0 && !pendingInvitation) {
        logger.warn(`${tag()} Email login rejected (reason=no_workspace_access)`);
        throw new ContractError(403, {
          error: 'No workspace access',
          message: 'You do not have access to any workspace. Please contact your administrator.',
        });
      }

      // Cookie base (used below for both invitation-pending and normal flows)
      const isProduction = config.env === 'production';
      const cookieBase = {
        httpOnly: true,
        secure: isProduction,
        sameSite: 'strict' as const,
        path: '/',
      };

      if (pendingInvitation) {
        // Invited user hasn't accepted yet — set pending auth cookie (mirrors OAuth flow)
        // and return a signal so the frontend redirects to the invite page.
        const userName = normalizedEmail.split('@')[0];

        reply.cookie(
          PENDING_AUTH_COOKIE,
          signPendingAuthToken({
            email: normalizedEmail,
            name: userName,
            providerUserId: `email-${normalizedEmail}`,
            provider: 'EMAIL',
            refreshToken: null,
            accessToken: null,
          }),
          {
            ...cookieBase,
            maxAge: 10 * 60 * 1000, // 10 minutes pending auth window
          },
        );

        logger.info(`${tag()} Email login succeeded (outcome=pending_invitation, invitationId=${pendingInvitation.invitationId})`);
        reply.status(200);
        return {
          success: true,
          invitationPending: true,
          invitationId: pendingInvitation.invitationId,
          pendingUserData: { email: normalizedEmail, name: userName },
          workspaces: [],
          userExistsButRemoved: false,
        };
      }

      const workspaceUser = workspaceUsers[0];
      const userName = workspaceUser.name || normalizedEmail.split('@')[0];

      reply.cookie(
        PENDING_AUTH_COOKIE,
        signPendingAuthToken({
          email: normalizedEmail,
          name: userName,
          providerUserId: `email-${normalizedEmail}`,
          provider: 'EMAIL',
          refreshToken: null,
          accessToken: null,
        }),
        {
          ...cookieBase,
          maxAge: 10 * 60 * 1000, // 10 minutes pending auth window
        },
      );

      // Build workspaces array for frontend auth machine
      const workspaces = workspaceUsers.map(u => ({
        id: u.workspaceId,
        name: u.workspace?.name || u.workspaceId,
        role: u.role,
      }));

      if (workspaceUsers.length === 1) {
        // Auth session (xs) + JWT cookies. The user row may still say GOOGLE/MICROSOFT for an
        // SSO account that set a password, so the method is pinned to EMAIL.
        await inWorkspace(
          ['AuthSession', 'User'],
          'email login: issue the session for the one workspace the member belongs to',
          { userId: workspaceUser.id, workspaceId: workspaceUser.workspaceId },
          async () => await completeLogin(input, reply, {
            user: workspaceUser,
            loginMethod: AuthProvider.EMAIL,
            cookieOptions: { sameSite: cookieBase.sameSite, secure: cookieBase.secure },
          }),
        );

        logger.info(`${tag()} Email login succeeded (outcome=single_workspace, count=1)`);
        return {
          success: true,
          workspaces,
          pendingUserData: { email: normalizedEmail, name: userName },
          userExistsButRemoved: false,
          autoLoginWorkspace: workspaceUser.workspaceId,
        };
      }

      logger.info(`${tag()} Email login succeeded (outcome=${workspaceOutcome(workspaceUsers.length)}, count=${workspaceUsers.length})`);
      return {
        success: true,
        workspaces,
        pendingUserData: { email: normalizedEmail, name: userName },
        userExistsButRemoved: false,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const deviceKeyRefusal = deviceKeyRequiredAnswer(error);
      if (deviceKeyRefusal) throw new ContractError(deviceKeyRefusal.status, deviceKeyRefusal.body);
      logger.error(`${tag()} Email login failed:`, error);
      throw new ContractError(500, {
        error: 'Login failed',
        message: `An unexpected error occurred during login. Error: ${'Internal server error'}`,
      });
    }
  });

  /**
   * Change password
   * POST /v2/auth/email/change-password
   * Requires authentication (req.user must be set)
   */
  changePassword = controller(api.authV2.emailChangePassword, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Authentication required' });
      }

      const { currentPassword, newPassword } = input.body;

      if (!currentPassword || !newPassword) {
        throw new ContractError(400, { error: 'Current password and new password are required' });
      }

      const passwordValidationError = validatePasswordComplexity(newPassword);
      if (passwordValidationError) {
        throw new ContractError(400, { error: passwordValidationError });
      }

      // Get user's orgMember
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { orgMemberId: true, email: true },
      });

      if (!user?.orgMemberId) {
        throw new ContractError(404, { error: 'User not found' });
      }

      const orgMember = await this.prisma.orgMember.findUnique({
        where: { memberId: user.orgMemberId },
      });

      const currentHash = orgMember ? await getPasswordHash(orgMember.memberId) : null;
      if (!orgMember || !currentHash) {
        throw new ContractError(400, { error: 'Password not set. Please use forgot password to set password.' });
      }

      // Verify current password
      const isValid = await verifyEmailPassword(currentPassword, currentHash);
      if (!isValid) {
        throw new ContractError(401, { error: 'Current password is incorrect' });
      }

      // Ensure new password is not the same as old
      const isSameAsOld = await verifyEmailPassword(newPassword, currentHash);
      if (isSameAsOld) {
        throw new ContractError(400, {
          error: 'New password must be different from your current password',
          message: 'New password must be different from your current password',
        });
      }

      // Hash and store new password
      const newHash = await hashPassword(newPassword);
      await setPasswordHash({ memberId: orgMember.memberId, orgId: orgMember.orgId, passwordHash: newHash });

      // Revoke every device's auth session for this org member — forces re-auth everywhere
      await authSessionService.revokeAllForOrgMember(orgMember.memberId, AuthSessionRevokeReason.PASSWORD_CHANGED);

      return { success: true, message: 'Password changed successfully. Please log in again.' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      throw new ContractError(500, { error: 'Failed to change password' });
    }
  });

  /**
   * Request a password reset code
   * POST /v2/auth/email/forgot-password
   * Public endpoint — sends 6-digit code to email
   */
  requestResetCode = controller(api.authV2.emailForgotPassword, async (input) => {
    try {
      const { email } = input.body;
      if (!email || typeof email !== 'string') {
        throw new ContractError(400, { error: 'Email is required' });
      }

      const normalizedEmail = email.toLowerCase().trim();

      if (!isEmailDomainAllowed(normalizedEmail)) {
        return { success: true, message: PASSWORD_RESET_REQUEST_MESSAGE };
      }

      // Rate-limit before account lookup so the public response stays uniform.
      const rateLimitKey = `pwdreset:ratelimit:${normalizedEmail}`;
      const rateLimited = await redisService.get(rateLimitKey);
      if (rateLimited) {
        return { success: true, message: PASSWORD_RESET_REQUEST_MESSAGE };
      }

      // Find orgMember
      const orgMember = await this.prisma.orgMember.findUnique({
        where: { email: normalizedEmail },
      });

      if (!orgMember || orgMember.leftAt) {
        return { success: true, message: PASSWORD_RESET_REQUEST_MESSAGE };
      }

      // Each new code resets the attempt counter, so cap how many codes an account gets per day.
      const dailyKey = `pwdreset:daily:${normalizedEmail}`;
      const redis = redisService.getClient();
      const codesToday = await redis.incr(dailyKey);
      if (codesToday === 1) {
        await redis.expire(dailyKey, 24 * 60 * 60);
      }
      if (codesToday > MAX_RESET_CODES_PER_DAY) {
        logger.warn('[AUTH] Password reset code request rejected (reason=daily_cap)');
        return { success: true, message: PASSWORD_RESET_REQUEST_MESSAGE };
      }

      // Generate 6-digit code
      const code = generateSixDigitCode();
      const attemptsKey = `pwdreset:attempts:${normalizedEmail}`;
      // Store in Redis with 15-min TTL, plus rate-limit flag (60 sec TTL)
      const payload: ResetCodePayload = { code };
      await Promise.all([
        redisService.set(
          `pwdreset:code:${normalizedEmail}`,
          JSON.stringify(payload),
          15 * 60, // 15 minutes
        ),
        redisService.del(attemptsKey),
        redisService.set(rateLimitKey, '1', 60), // 60-second rate limit
      ]);

      // Send email via existing SMTP
      const emailResult = await emailService.sendEmail({
        to: normalizedEmail,
        subject: 'Xyne Spaces Password Reset Code',
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto;">
            <h2>Password Reset</h2>
            <p>You requested a password reset for your Xyne Spaces account.</p>
            <p style="font-size: 28px; font-weight: bold; letter-spacing: 4px; padding: 16px; background: #f5f5f5; border-radius: 8px; text-align: center;">${code}</p>
            <p>This code expires in 15 minutes.</p>
            <p>If you didn't request this, ignore this email.</p>
          </div>
        `,
        text: `Your Xyne Spaces password reset code is: ${code}\n\nThis code expires in 15 minutes.\n`,
      });

      if (!emailResult.success) {
        // Clean up the code since email failed
        await Promise.all([
          redisService.del(`pwdreset:code:${normalizedEmail}`),
          redisService.del(attemptsKey),
          redisService.del(rateLimitKey),
        ]);
        throw new ContractError(500, { error: 'Failed to send reset email. Please try again.' });
      }

      return { success: true, message: PASSWORD_RESET_REQUEST_MESSAGE };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      throw new ContractError(500, { error: 'An unexpected error occurred' });
    }
  });

  /**
   * Reset password with code
   * POST /v2/auth/email/reset-password
   * Public endpoint — verifies code and updates password
   */
  resetPassword = controller(api.authV2.emailResetPassword, async (input) => {
    try {
      const { email, code, newPassword } = input.body;

      if (!email || !code || !newPassword) {
        throw new ContractError(400, { error: 'Email, code, and new password are required' });
      }

      const passwordValidationError = validatePasswordComplexity(newPassword);
      if (passwordValidationError) {
        throw new ContractError(400, { error: passwordValidationError });
      }

      const normalizedEmail = email.toLowerCase().trim();
      if (!isEmailDomainAllowed(normalizedEmail)) {
        throw new ContractError(400, { error: 'Invalid or expired code' });
      }

      const redisKey = `pwdreset:code:${normalizedEmail}`;
      const attemptsKey = `pwdreset:attempts:${normalizedEmail}`;

      // Count the attempt before reading the code: INCR is atomic, so concurrent guesses can't
      // all compare before the cap applies. The counter is left to expire on exhaustion (not
      // deleted), or in-flight requests would start a fresh count.
      const redis = redisService.getClient();
      const attempts = await redis.incr(attemptsKey);
      if (attempts === 1) {
        await redis.expire(attemptsKey, 15 * 60);
      }
      if (attempts > MAX_RESET_CODE_ATTEMPTS) {
        await redisService.del(redisKey);
        throw new ContractError(400, { error: 'Too many failed attempts. Please request a new code.' });
      }

      const raw = await redisService.get(redisKey);
      if (!raw) {
        throw new ContractError(400, { error: 'Invalid or expired code' });
      }

      let payload: ResetCodePayload;
      try {
        payload = JSON.parse(raw) as ResetCodePayload;
      } catch {
        throw new ContractError(400, { error: 'Invalid or expired code' });
      }

      if (!resetCodeMatches(payload.code, code)) {
        if (attempts >= MAX_RESET_CODE_ATTEMPTS) {
          await redisService.del(redisKey);
          throw new ContractError(400, { error: 'Too many failed attempts. Please request a new code.' });
        }

        throw new ContractError(400, { error: 'Invalid code' });
      }

      // Get orgMember
      const orgMember = await this.prisma.orgMember.findUnique({
        where: { email: normalizedEmail },
      });

      if (!orgMember || orgMember.leftAt) {
        throw new ContractError(400, { error: 'Account not found' });
      }

      const existingHash = await getPasswordHash(orgMember.memberId);
      if (existingHash) {
        // Ensure new password is not the same as old when a password already exists.
        const isSameAsOld = await verifyEmailPassword(newPassword, existingHash);
        if (isSameAsOld) {
          throw new ContractError(400, {
            error: 'New password must be different from your current password',
            message: 'New password must be different from your current password',
          });
        }
      }

      // Update password
      const newHash = await hashPassword(newPassword);
      await setPasswordHash({ memberId: orgMember.memberId, orgId: orgMember.orgId, passwordHash: newHash });

      // Auth sessions are org-level: one revoke covers every workspace and device.
      await authSessionService.revokeAllForOrgMember(orgMember.memberId, AuthSessionRevokeReason.PASSWORD_RESET);

      // Delete the code from Redis (it's been consumed)
      await Promise.all([
        redisService.del(redisKey),
        redisService.del(attemptsKey),
      ]);

      return { success: true, message: 'Password reset successful. You can now log in.' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      throw new ContractError(500, { error: 'An unexpected error occurred' });
    }
  });
}

export const emailAuthController = new EmailAuthController();
