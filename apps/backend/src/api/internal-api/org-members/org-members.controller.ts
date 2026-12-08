import { internalApi } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { db } from '@/database/client';

/**
 * GET /internal/org-members/check?email=:email (routes/internal.ts before), internal-service login.
 * Whether an email belongs to an active organization member:
 * - 200 { isActiveMember: true, memberId, orgId, orgName } if found and active
 * - 200 { isActiveMember: false } if not found or inactive
 * - 400 { error: "Bad Request", message: "email required" } if email missing
 * - 503 { error: "Service Unavailable" } on database errors
 */
export const orgMemberCheck = controller(internalApi.orgMembers.check, async ({ query }) => {
  const email = (query.email as { toString(): string } | undefined)?.toString().toLowerCase();

  if (!email) {
    throw new ContractError(400, {
      error: 'Bad Request',
      message: 'email required',
    });
  }

  let member;
  try {
    member = await db.orgMember.findUnique({
      where: { email },
      select: {
        memberId: true,
        leftAt: true,
        orgId: true,
        organization: {
          select: { name: true },
        },
      },
    });
  } catch {
    throw new ContractError(503, { error: 'Service Unavailable' });
  }

  if (!member || member.leftAt !== null) {
    return { isActiveMember: false };
  }

  return {
    isActiveMember: true,
    memberId: member.memberId,
    orgId: member.orgId,
    orgName: member.organization.name,
  };
});
