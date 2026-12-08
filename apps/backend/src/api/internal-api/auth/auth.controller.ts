import { internalApi } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { db } from '@/database/client';
import { getPasswordHash } from '@/services/orgMemberCredentialService';
import { verifyPassword } from '@/utils/passwordUtils';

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
 * POST /internal/auth/email/login (routes/internal.ts before), internal-service login.
 * Validates email/password for an active org member:
 * - 200 { success: true, user: { email, name, orgId, orgName, orgRole, memberId } } when credentials are valid
 * - 200 { success: false } if the member does not exist, is inactive, has no password hash, or the password is incorrect
 * - 400 { error: "Bad Request", message: "email and password are required" } if email or password is missing
 * - 400 { error: "Bad Request", message: "password must be between 1 and 128 characters" } if password length is invalid
 * - 503 { error: "Service Unavailable" } on database errors
 */
export const emailLogin = controller(internalApi.auth.emailLogin, async ({ body }): Promise<EmailLoginAnswer> => {
  const sent = body as { email?: unknown; password?: unknown } | null | undefined;
  const email = sent?.email;
  const password = sent?.password;

  if (typeof email !== 'string' || typeof password !== 'string') {
    throw new ContractError(400, {
      error: 'Bad Request',
      message: 'email and password are required',
    });
  }

  if (password.length === 0 || password.length > 128) {
    throw new ContractError(400, {
      error: 'Bad Request',
      message: 'password must be between 1 and 128 characters',
    });
  }

  const normalizedEmail = email.toLowerCase().trim();
  if (!normalizedEmail) {
    throw new ContractError(400, {
      error: 'Bad Request',
      message: 'email is required',
    });
  }

  try {
    const member = await db.orgMember.findUnique({
      where: { email: normalizedEmail },
      select: {
        memberId: true,
        email: true,
        role: true,
        leftAt: true,
        orgId: true,
        organization: {
          select: { name: true },
        },
      },
    });

    if (!member || member.leftAt !== null) {
      return { success: false };
    }

    const storedHash = await getPasswordHash(member.memberId);
    if (!storedHash) {
      return { success: false };
    }

    const isValid = await verifyPassword(password, storedHash);
    if (!isValid) {
      return { success: false };
    }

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
