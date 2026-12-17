/**
 *
 * Human explanation of this file :
 *
 * what the approval screen points out about a waiting request, beside the request itself. Only to read: nothing here
 * refuses a request, and nothing here is part of what is approved, of the checklist or of the fingerprint.
 *
 *   isNew      -> the git orgs and the image that nothing in use has: no approved environment (the vault's list, read
 *                 through the data plane), and no built-in profile. A built-in profile says which repositories it has,
 *                 and not which image, so that one is compared with approved environments only. null when the
 *                 vault's list can't be read: the screen then says it could not compare, never that nothing is new
 *   requester  -> their role, how many other requests of theirs wait, and how many environments they asked for were
 *                 approved (the vault's records; null when they can't be read). A rejected request is not kept, so
 *                 there is no count of those
 *   workspace  -> the name of the workspace the environment is for; null when claw-auth does not know the id
 *
 * The commands to look at twice are not here: the screen finds them itself, in the text it shows (xyne-claw-shared
 * sandbox-env/command-warnings.ts).
 *
 * The role is claw-auth's own copy of Spaces' membership (routes/spaces-sync.ts): a workspace is a connected_surfaces
 * row, the person's place in it a user_surface_identities row, and their role is the one they have in the workspace's
 * organization (org_members). claw-auth keeps no role per workspace.
 */
import { DEFAULT_REPO_CONFIGS, gitScopeReposForProfile, type RepoConfigMap } from "xyne-claw-shared";
import { gatewayOrgOfRepo } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { orgsOf } from "./org-tokens.js";
import type { EnvironmentSettings } from "./settings.js";

/** What an approved environment has in use. */
export interface InUse {
  repos: string[];
  image: string | null;
  requestedByUserId: string;
}

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER" | "COMMUNITY_MEMBER";

/** Where the facts come from: claw-auth's database, and the vault's list through the data plane. */
export interface WarningSources {
  /** Every approved environment. Throws when the data plane can't be read. */
  approvedInUse(): Promise<InUse[]>;
  /** How many requests of this person wait, without `exceptId`. */
  otherPending(userId: string, exceptId: string): Promise<number>;
  /** A workspace's name, and this person's place in it; null when claw-auth does not know the workspace. */
  workspacePlace(workspaceId: string, userId: string): Promise<{ name: string | null; member: boolean; role: WorkspaceRole | null } | null>;
}

export interface ApprovalWarnings {
  isNew: { orgs: string[]; image: boolean } | null;
  requester: {
    /** In the workspace the environment is for: a member of it, and their role in its organization. null: not known. */
    place: { member: boolean; role: WorkspaceRole | null } | null;
    otherPending: number | null;
    approvedBefore: number | null;
  };
  /** null: claw-auth knows no workspace with this id. */
  workspace: { name: string | null } | null;
}

/** The git orgs of the built-in profiles' repositories. */
export function builtInOrgs(profiles: RepoConfigMap = DEFAULT_REPO_CONFIGS): Set<string> {
  return new Set(Object.values(profiles).flatMap((profile) => gitScopeReposForProfile(profile).flatMap((repo) => gatewayOrgOfRepo(repo) ?? [])));
}

/** Those of `orgs` that no approved environment and no built-in profile has. */
function newOrgs(orgs: readonly string[], inUse: readonly InUse[]): string[] {
  const known = new Set([...builtInOrgs(), ...inUse.flatMap((environment) => environment.repos.flatMap((repo) => gatewayOrgOfRepo(repo) ?? []))]);
  return orgs.filter((org) => !known.has(org));
}

function newIn(settings: EnvironmentSettings, inUse: readonly InUse[]): NonNullable<ApprovalWarnings["isNew"]> {
  return {
    orgs: newOrgs(orgsOf(settings), inUse),
    image: !inUse.some((environment) => environment.image === settings.image),
  };
}

/** A source that can't be read gives null, which the screen says; it never stops the request from being shown. */
const orNull = <T>(value: Promise<T>): Promise<T | null> => value.catch(() => null);

export async function approvalWarnings(
  sources: WarningSources,
  request: {
    id: string;
    /** null for a request that belongs to none: a git org's new token. */
    workspaceId: string | null;
    requestedByUserId: string;
    /** null when the request has none, or they no longer read. */
    settings: EnvironmentSettings | null;
    /** For a change of an existing profile: the git orgs it adds. */
    change?: { orgs: readonly string[] };
  },
): Promise<ApprovalWarnings> {
  const { id, workspaceId, requestedByUserId, settings, change } = request;
  const [inUse, otherPending, place] = await Promise.all([
    orNull(sources.approvedInUse()),
    orNull(sources.otherPending(requestedByUserId, id)),
    workspaceId === null ? null : orNull(sources.workspacePlace(workspaceId, requestedByUserId)),
  ]);
  return {
    isNew: settings && inUse ? newIn(settings, inUse) : change && inUse ? { orgs: newOrgs(change.orgs, inUse), image: false } : null,
    requester: {
      place: place && { member: place.member, role: place.role },
      otherPending,
      approvedBefore: inUse && inUse.filter((environment) => environment.requestedByUserId === requestedByUserId).length,
    },
    workspace: place && { name: place.name },
  };
}
