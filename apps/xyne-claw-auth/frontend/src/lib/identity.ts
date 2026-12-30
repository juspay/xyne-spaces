/**
 * Current-user identity aliases.
 *
 * The SPA authenticates against the Spaces backend, whose `user.id` is the
 * workspace-scoped Spaces id. Claw-owned rows (Agent.ownerUserId,
 * Skill.ownerUserId, ClawAdmin.userId, connector ownerUserId, …) are keyed by
 * the canonical Claw id — and pre-canonicalization rows still carry the raw
 * Spaces id. Either form can legitimately mean "this is me".
 *
 * `useAuth` populates the alias set once at login (both id forms); every
 * ownership/identity comparison must go through `isCurrentUser` instead of
 * `=== userId`, or post-canonicalization users lose edit/share controls on
 * their own resources.
 */

let currentUserIds = new Set<string>();

export function setCurrentUserIds(ids: Array<string | null | undefined>): void {
  currentUserIds = new Set(
    ids
      .filter((id): id is string => typeof id === "string")
      .map((id) => id.trim())
      .filter((id) => id.length > 0),
  );
}

/** True when `id` is ANY wire representation of the logged-in user. */
export function isCurrentUser(id: string | null | undefined): boolean {
  return !!id && currentUserIds.has(id);
}

/** May the logged-in user change this skill? An admin for one the whole org uses, its owner for a personal one. */
export function canEditSkill(skill: { scope: string; ownerUserId?: string | null }, isAgentAdmin: boolean | undefined): boolean {
  return skill.scope === "global" ? !!isAgentAdmin : isCurrentUser(skill.ownerUserId);
}

/** Who a passkey made in this browser is for, as the passkey manager lists it (set by useAuth). */
let passkeyAccount: { name: string; displayName: string } | undefined;

export function setPasskeyAccount(user: { email: string; name: string } | undefined): void {
  passkeyAccount = user ? { name: user.email || user.name, displayName: user.name || user.email } : undefined;
}

/** The passkey's account name is the email (one per account), shown with the person's name. */
export function currentPasskeyAccount(fallback: string): { name: string; displayName: string } {
  return passkeyAccount ?? { name: fallback, displayName: fallback };
}
