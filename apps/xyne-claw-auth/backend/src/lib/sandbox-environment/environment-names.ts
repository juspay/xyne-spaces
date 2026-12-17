/**
 *
 * Human explanation of this file :
 *
 * an approved sandbox environment's name is its own. Its signed settings, its files and its profile row all go by
 * that name, so no other profile may ever be made or kept under it, and a claim for it is answered only for the
 * profile row its approval wrote, in its workspace, for a run there.
 *
 * environmentBindingProblem -> is this profile row the approved environment, for a run in its workspace? (the claim
 *                              route refuses otherwise, before it signs the claim's list)
 *
 * An approved environment's profile row is never deleted (no route here does, and the vault refuses it): it is switched
 * off instead, so its name stays its own. No other profile can be made under a name that is taken: every new one is an
 * approved request, and requests.ts nameProblem and the vault refuse the name.
 */

/** A profile row, as far as these checks read it. */
export interface ProfileRowBinding {
  key: string;
  workspaceId: string | null;
  approvedRequestId: string | null;
}

/** An environment's approved request, as far as these checks read it. */
export interface ApprovedEnvironment {
  id: string;
  workspaceId: string;
}

/**
 * Why a claim for the environment named `profile` is refused, or null: the profile row must be the one the
 * environment's approval wrote (its approvedRequestId), owned by the environment's workspace, and the run must be in
 * that workspace. Anything else (the row deleted and made again under the same name, by any editor; the row moved;
 * another workspace's run) is refused.
 */
export function environmentBindingProblem(input: { row: ProfileRowBinding | undefined; approved: ApprovedEnvironment | null; runWorkspaceId: string | null | undefined }): string | null {
  if (!input.approved) return "no approved environment has this name";
  if (!input.row) return "no profile has this name";
  if (input.row.approvedRequestId !== input.approved.id) return "the profile is not the one the environment's approval wrote";
  if (input.row.workspaceId !== input.approved.workspaceId) return "the profile is not in the environment's workspace";
  if (input.runWorkspaceId !== input.approved.workspaceId) return "the run is not in the environment's workspace";
  return null;
}
