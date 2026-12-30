import type { ListResult } from '../../../../../packages/xyne-claw-shared/browser/device';
import { changeClawOrgAdmins } from './clawDevice';
import { clawApiRequest, clawErrorText, clawRequest, isPasskeyCancelled } from './clawRequest';
import type {
  AddableOrgRole,
  ConnectedSurface,
  OrgDetail,
  OrgMemberRow,
  OrgRole,
  OrgSummary,
} from './clawOrgTypes';

export const listClawOrganizations = (userId: string): Promise<OrgSummary[]> =>
  clawApiRequest<OrgSummary[]>('/organizations', { userId });

export const getClawOrganization = (orgId: string, userId: string): Promise<OrgDetail> =>
  clawApiRequest<OrgDetail>(`/organizations/${encodeURIComponent(orgId)}`, { userId });

export const listClawOrganizationSurfaces = (
  orgId: string,
  userId: string,
): Promise<ConnectedSurface[]> =>
  clawRequest<ConnectedSurface[]>(`/api/v1/organizations/${encodeURIComponent(orgId)}/surfaces`, {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    headers: { 'x-user-id': userId },
  });

export const storeClawSlackConfigToken = async (
  orgId: string,
  accessToken: string,
  refreshToken: string,
  userId: string,
): Promise<void> => {
  await clawApiRequest<unknown>('/surfaces/slack/config-token', {
    method: 'POST',
    userId,
    body: JSON.stringify({ orgId, accessToken, refreshToken }),
  });
};

const isAdminRole = (role: OrgRole): boolean => role !== 'MEMBER';

/** The passkey is asked for exactly the people the page shows, not for whom claw-auth names. */
const changedSinceShown = (): Error =>
  new Error('Someone’s account changed since you opened this page. Reload it and try again.');

const labelled = ({ userId, name, email }: OrgMemberRow): { id: string; name: string } => ({
  id: userId,
  name: name ? `${name} (${email})` : email,
});

const memberPath = (orgId: string, userId: string): string =>
  `/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`;

/**
 * Add `person` (named `name` on the page). An admin is put on the org's list of admins first, with
 * the passkey, once claw-auth said it would add them.
 */
export const addClawOrganizationMember = async (
  orgId: string,
  person: { id: string; name: string },
  role: AddableOrgRole,
  userId: string,
): Promise<void> => {
  const path = `/organizations/${encodeURIComponent(orgId)}/members`;
  const init = { method: 'POST', body: JSON.stringify({ userIdOrEmail: person.id, role }) };
  if (isAdminRole(role)) {
    const added = await clawApiRequest<{ userId: string }>(`${path}?check=1`, { ...init, userId });
    if (added.userId !== person.id) throw changedSinceShown();
    await changeClawOrgAdmins(orgId, 'add', [person]);
  }
  await clawApiRequest<unknown>(path, { ...init, userId, approves: 'org-member-add' });
};

/** Add several people with one approval of the list; what happened to each. */
export const addClawOrganizationMembers = async (
  orgId: string,
  people: { id: string; name: string }[],
  role: AddableOrgRole,
  userId: string,
): Promise<ListResult[]> => {
  const path = `/organizations/${encodeURIComponent(orgId)}/members/list`;
  const ids = people.map(person => person.id);
  const init = { method: 'POST', body: JSON.stringify({ people: ids, role }) };
  if (isAdminRole(role)) {
    const { userIds } = await clawApiRequest<{ userIds: string[] }>(`${path}?check=1`, {
      ...init,
      userId,
    });
    if (userIds.join('\n') !== ids.join('\n')) throw changedSinceShown();
    await changeClawOrgAdmins(orgId, 'add', people);
  }
  const names = Object.fromEntries(people.map(({ id, name }) => [id, name]));
  const { results } = await clawApiRequest<{ results: ListResult[] }>(path, {
    ...init,
    userId,
    shown: { names },
    approves: 'org-member-add-list',
  });
  return results;
};

/**
 * Becoming or stopping being an admin changes the org's list of admins first, as adding one does.
 * A member becomes an owner in two steps, an admin first: each is approved on its own.
 */
export const updateClawOrganizationMemberRole = async (
  orgId: string,
  member: OrgMemberRow,
  role: OrgRole,
  userId: string,
): Promise<void> => {
  const path = memberPath(orgId, member.userId);
  const init = { method: 'PATCH', body: JSON.stringify({ role }) };
  if (isAdminRole(role) !== isAdminRole(member.role)) {
    await clawApiRequest<unknown>(`${path}?check=1`, { ...init, userId });
    await changeClawOrgAdmins(orgId, isAdminRole(role) ? 'add' : 'remove', [labelled(member)]);
  }
  if (role !== 'OWNER' || member.role !== 'MEMBER') {
    await clawApiRequest<unknown>(path, { ...init, userId, approves: 'org-member-role' });
    return;
  }
  await clawApiRequest<unknown>(path, {
    method: 'PATCH',
    body: JSON.stringify({ role: 'ADMIN' }),
    userId,
    approves: 'org-member-role',
  });
  try {
    await clawApiRequest<unknown>(path, { ...init, userId, approves: 'org-member-role' });
  } catch (err) {
    const why = isPasskeyCancelled(err)
      ? 'Choose Owner again to finish.'
      : clawErrorText(err, 'Try again.');
    throw new Error(`${member.name || member.email} is now an admin, but not an owner yet. ${why}`);
  }
};

export const removeClawOrganizationMember = async (
  orgId: string,
  member: OrgMemberRow,
  userId: string,
): Promise<void> => {
  const path = memberPath(orgId, member.userId);
  if (isAdminRole(member.role)) {
    await clawApiRequest<unknown>(`${path}?check=1`, { method: 'DELETE', userId });
    await changeClawOrgAdmins(orgId, 'remove', [labelled(member)]);
  }
  await clawApiRequest<unknown>(path, { method: 'DELETE', userId, approves: 'org-member-remove' });
};
