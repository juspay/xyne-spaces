import { UserStatus } from '@xyne/shared';
import { loadTokenUserAndOrgMemberData } from '@/bypassAcl/requestAuthServices';
import { isEmailDomainAllowed } from '@/services/emailDomainPolicy';

/** Who a verified token says is calling. */
export type MemberClaims = { sub: string; workspaceId: string; memberId: string };

type Loaded = Awaited<ReturnType<typeof loadTokenUserAndOrgMemberData>>;
type MemberUserRow = NonNullable<Loaded[0]>;
type MemberOrgRow = NonNullable<Loaded[1]>;

/** Whether the user is out of their workspace: they left it or are not ACTIVE (`users.status` is text, so any other value counts). */
export function removedFromWorkspace(user: { leftAt: Date | null; status: string }): boolean {
  return !!user.leftAt || user.status !== UserStatus.ACTIVE;
}

/** Whether the org member left the organisation. */
export function removedFromOrg(orgMember: { leftAt: Date | null }): boolean {
  return !!orgMember.leftAt;
}

export type MemberAdmission =
  | { ok: true; user: MemberUserRow; orgMember: MemberOrgRow }
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'removed-from-workspace' | 'removed-from-org' | 'email-domain'; user: MemberUserRow; orgMember: MemberOrgRow };

/**
 * The member a verified token names, re-checked on every request, in this order: the user and
 * org member exist and are the token's (in its workspace), the user is still in the workspace,
 * the member still in the organisation, and the email domain is allowed. Each login answers a
 * refusal its own way. Used by the session login, the Claw session login and the Claw user login.
 */
export async function admitMember(claims: MemberClaims): Promise<MemberAdmission> {
  const [user, orgMember] = await loadTokenUserAndOrgMemberData(claims.sub, claims.workspaceId, claims.memberId);
  if (!user || !orgMember || user.workspaceId !== claims.workspaceId || user.orgMemberId !== claims.memberId) {
    return { ok: false, reason: 'not-found' };
  }
  if (removedFromWorkspace(user)) return { ok: false, reason: 'removed-from-workspace', user, orgMember };
  if (removedFromOrg(orgMember)) return { ok: false, reason: 'removed-from-org', user, orgMember };
  if (!isEmailDomainAllowed(user.email)) return { ok: false, reason: 'email-domain', user, orgMember };
  return { ok: true, user, orgMember };
}
