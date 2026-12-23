import { internalApi } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { findActiveOrgMember, findEmailsDeactivatedSince } from '@/bypassAcl/authServices';

/**
 * GET /internal/org-members/check?email=:email (routes/internal.ts before), internal-service login.
 * Whether an email belongs to an active organization member:
 * - 200 { isActiveMember: true, memberId, orgId, orgName, orgRole } if found and active
 * - 200 { isActiveMember: false } if not found, left the org, or deactivated in every workspace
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
    member = await findActiveOrgMember(email);
  } catch {
    throw new ContractError(503, { error: 'Service Unavailable' });
  }

  if (!member) {
    return { isActiveMember: false };
  }

  return {
    isActiveMember: true,
    memberId: member.memberId,
    orgId: member.orgId,
    orgName: member.organization.name,
    orgRole: member.role,
  };
});

// The longest certificate lifetime (180 days) plus 1 day: whoever left before that has no valid certificate.
// An older `since` is capped, not refused, so the poll still works after a long outage.
const MAX_LOOKBACK_MS = 181 * 24 * 60 * 60 * 1000;

/** GET /internal/org-members/deactivated?since=:isoDate: who the mTLS service must revoke device certificates for. */
export const orgMembersDeactivated = controller(internalApi.orgMembers.deactivated, async ({ query }) => {
  const since = new Date(typeof query.since === 'string' ? query.since : NaN);
  if (Number.isNaN(since.getTime())) {
    throw new ContractError(400, { error: 'Bad Request', message: 'since must be an ISO date' });
  }

  try {
    return { emails: await findEmailsDeactivatedSince(new Date(Math.max(since.getTime(), Date.now() - MAX_LOOKBACK_MS))) };
  } catch {
    throw new ContractError(503, { error: 'Service Unavailable' });
  }
});
