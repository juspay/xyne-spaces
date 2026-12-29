import { internalApi } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { checkLoginIdentity, findDeactivatedSince, findOrgMemberForMtls, listOrgMembers } from '@/bypassAcl/authServices';

/**
 * GET /internal/org-members/check?email=:email (routes/internal.ts before), internal-service login.
 * Whether an email belongs to an active organization member:
 * - 200 { isActiveMember: true, memberId, orgId, orgName, orgRole, name } if found and active, or removed and invited again
 *   + `identity` if the provider login was sent. A refused login stays `isActiveMember: true`: false revokes certificates
 * - 200 { isActiveMember: false, memberId } if they left the org or are deactivated in every workspace, without memberId if not found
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
    member = await findOrgMemberForMtls(email);
  } catch {
    throw new ContractError(503, { error: 'Service Unavailable' });
  }

  if (!member?.isActive) {
    return { isActiveMember: false, memberId: member?.memberId };
  }

  return {
    isActiveMember: true,
    memberId: member.memberId,
    orgId: member.orgId,
    orgName: member.organization.name,
    orgRole: member.role,
    name: member.name,
    ...(query.providerUserId
      ? { identity: checkLoginIdentity(member.users, query.providerUserId, query.emailVerified === 'true') }
      : {}),
  };
});

/** GET /internal/org-members?orgId=: the mTLS admin page's people. */
export const orgMembersList = controller(internalApi.orgMembers.list, async ({ query }) => {
  try {
    const { total, members } = await listOrgMembers(query);
    return {
      data: members.map(({ memberId, email, name, role, isActive }) => ({ memberId, email, name, orgRole: role, isActive })),
      meta: { total, page: query.page, limit: query.limit },
    };
  } catch {
    throw new ContractError(503, { error: 'Service Unavailable' });
  }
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
    const members = await findDeactivatedSince(new Date(Math.max(since.getTime(), Date.now() - MAX_LOOKBACK_MS)));
    return { members, emails: [...new Set(members.map(({ email }) => email))] };
  } catch {
    throw new ContractError(503, { error: 'Service Unavailable' });
  }
});
