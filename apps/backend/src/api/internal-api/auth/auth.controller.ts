import { AuthProvider } from '@xyne/shared';
import { internalApi } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { findActiveOrgMember, getLoginPasswordHash } from '@/bypassAcl/authServices';
import { findAuthIdentityByEmailData } from '@/bypassAcl/userServices';
import { isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { startEmailLoginAttempt } from '@/services/emailLoginLimitService';
import { migrateLegacyIdentity } from '@/services/legacyIdentityMigrationHelper';
import { openMtlsPassword } from '@/services/mtlsPasswordBox';
import { logger } from '@/utils/logger';
import { DUMMY_PASSWORD_HASH, verifyEmailPassword } from '@/utils/passwordUtils';

/** A box this long holds far more than the 128 characters a password may have. */
const MAX_SEALED_PASSWORD_LENGTH = 4096;

type EmailLoginAnswer = {
  success: boolean;
  user?: {
    email: string;
    name: string;
    orgId: string;
    orgName: string;
    orgRole: string;
    memberId: string;
  };
};

/**
 * POST /internal/auth/email/login (routes/internal.ts before), mtls-service login.
 * Validates email and sealedPassword (services/mtlsPasswordBox.ts) for an active org member:
 * - 200 { success: true, user: { email, name, orgId, orgName, orgRole, memberId } } when credentials are valid
 * - 200 { success: false } if the member does not exist, is inactive, has no password hash, or the password is incorrect,
 *   and also when the email domain is not allowed, the account uses SSO, or the email is locked out
 * - 400 { error: "Bad Request", message: "email and password are required" } if email or password is missing
 * - 400 { error: "SEALED_PASSWORD_UNREADABLE" } if no key opens the box: not a wrong password, so not counted as one
 * - 400 { error: "Bad Request", message: "password must be between 1 and 128 characters" } if password length is invalid
 * - 503 { error: "Service Unavailable" } on database errors
 */
export const emailLogin = controller(internalApi.auth.emailLogin, async ({ body }): Promise<EmailLoginAnswer> => {
  const sent = body as { email?: unknown; password?: unknown; sealedPassword?: unknown } | null | undefined;
  const email = sent?.email;
  const sealed = sent?.sealedPassword;
  // TODO: accept only sealedPassword once every mTLS service sends it.
  const secret = sealed ?? sent?.password;

  if (typeof email !== 'string' || typeof secret !== 'string') {
    throw new ContractError(400, {
      error: 'Bad Request',
      message: 'email and password are required',
    });
  }

  const normalizedEmail = email.toLowerCase().trim();
  if (!normalizedEmail) {
    throw new ContractError(400, {
      error: 'Bad Request',
      message: 'email is required',
    });
  }

  if (typeof sealed === 'string' && sealed.length > MAX_SEALED_PASSWORD_LENGTH) {
    throw new ContractError(400, { error: 'Bad Request', message: 'sealedPassword is too long' });
  }

  const password = typeof sealed === 'string' ? openMtlsPassword(sealed, normalizedEmail) : secret;
  if (password === null) {
    logger.error('[AUTH] Internal email login: MTLS_PASSWORD_PRIVATE_KEY does not open the sealed password');
    throw new ContractError(400, {
      error: 'SEALED_PASSWORD_UNREADABLE',
      message: 'sealedPassword cannot be opened',
    });
  }

  if (password.length === 0 || password.length > 128) {
    throw new ContractError(400, {
      error: 'Bad Request',
      message: 'password must be between 1 and 128 characters',
    });
  }

  // The caller gets the same answer for every refusal, so the reason is only in the log.
  const reject = (reason: string): EmailLoginAnswer => {
    logger.warn(`[AUTH] Internal email login rejected (reason=${reason})`);
    return { success: false };
  };

  if (!isEmailDomainAllowed(normalizedEmail)) {
    return reject('email_domain_not_allowed');
  }

  try {
    const attempt = await startEmailLoginAttempt(normalizedEmail, { perEmailOnly: true });
    if (attempt.lockout) {
      return reject(`rate_limited, scope=${attempt.lockout.scope}`);
    }

    const member = await findActiveOrgMember(normalizedEmail);
    const storedHash = member ? await getLoginPasswordHash(member.memberId) : null;

    // With no password to check, the dummy hash keeps the answer as slow as a wrong password.
    const isValid = await verifyEmailPassword(password, storedHash ?? DUMMY_PASSWORD_HASH);

    if (!member || !storedHash || !isValid) {
      await attempt.fail();
      return reject('invalid_credentials');
    }

    // Same as the main login: repair a placeholder identity first, then refuse an account that uses SSO.
    await migrateLegacyIdentity({
      email: normalizedEmail,
      authProvider: AuthProvider.EMAIL,
      providerUserId: `email-${normalizedEmail}`,
    });
    const identity = await findAuthIdentityByEmailData(normalizedEmail);
    if (identity && identity.authProvider !== AuthProvider.EMAIL) {
      return reject('provider_mismatch');
    }

    await attempt.succeed();

    const name = normalizedEmail.split('@')[0] || normalizedEmail;
    return {
      success: true,
      user: {
        email: member.email,
        name,
        orgId: member.orgId,
        orgName: member.organization.name,
        orgRole: member.role,
        memberId: member.memberId,
      },
    };
  } catch {
    throw new ContractError(503, { error: 'Service Unavailable' });
  }
});
