/**
 *
 * Human explanation of this file :
 *
 * what the approval screen points out about a waiting request, beside the request itself. Only to read: nothing here
 * refuses a request, and nothing here is part of what is approved, of the checklist or of the fingerprint. A person who
 * asked and is not a member of the workspace (requester.place) is refused at approval all the same: requests.ts checks
 * it, and lists it with the reasons the request can't be approved.
 *
 *   isNew      -> the git orgs (a GitHub owner, a Bitbucket project) and the image that this Claw org has not used yet:
 *                 none of its approved environments has them (the vault's list, read through the data plane), and for a
 *                 git org it has no git token either. A repository of somebody else's git org is always here: the
 *                 screen asks the admin whether it is meant. Whether another Claw org uses that git org is never said.
 *                 null when the vault's list can't be read: the screen then says it could not compare, never that
 *                 nothing is new
 *   requester  -> their role, how many other requests of theirs wait, and how many environments they asked for were
 *                 approved (the vault's records; null when they can't be read). A rejected request is not kept, so
 *                 there is no count of those
 *   workspace  -> the name of the workspace the environment is for; null when the org has none with the id
 *
 * Everything is compared with the Claw org the request belongs to, and no other: `sources` are that org's.
 *
 * The commands to look at twice are not here: the screen finds them itself, in the text it shows (xyne-claw-shared
 * sandbox-env/command-warnings.ts).
 *
 * The role is claw-auth's own copy of Spaces' membership (routes/spaces-sync.ts): a workspace is a connected_surfaces
 * row, the person's place in it a user_surface_identities row, and their role is the one they have in the workspace's
 * organization (org_members). claw-auth keeps no role per workspace.
 */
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
  /** Every approved environment of the org. Throws when the data plane can't be read. */
  approvedInUse(): Promise<InUse[]>;
  /** How many requests of this person wait, without `exceptId`. */
  otherPending(userId: string, exceptId: string): Promise<number>;
  /** The name of a workspace of the org, and this person's place in it; null when the org has no such workspace. */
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
  /** null: the org has no workspace with this id. */
  workspace: { name: string | null } | null;
}

/** Those of `orgs` the Claw org has no git token for, and none of its approved environments has. */
function newOrgs(orgs: readonly string[], withToken: readonly string[], inUse: readonly InUse[]): string[] {
  const known = new Set([...withToken, ...inUse.flatMap((environment) => environment.repos.flatMap((repo) => gatewayOrgOfRepo(repo) ?? []))]);
  return orgs.filter((org) => !known.has(org));
}

function newIn(settings: EnvironmentSettings, withToken: readonly string[], inUse: readonly InUse[]): NonNullable<ApprovalWarnings["isNew"]> {
  return {
    orgs: newOrgs(orgsOf(settings), withToken, inUse),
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
    /** The request's git orgs the Claw org already has a token for. */
    withToken?: readonly string[];
  },
): Promise<ApprovalWarnings> {
  const { id, workspaceId, requestedByUserId, settings, change, withToken = [] } = request;
  const [inUse, otherPending, place] = await Promise.all([
    orNull(sources.approvedInUse()),
    orNull(sources.otherPending(requestedByUserId, id)),
    workspaceId === null ? null : orNull(sources.workspacePlace(workspaceId, requestedByUserId)),
  ]);
  return {
    isNew: settings && inUse ? newIn(settings, withToken, inUse) : change && inUse ? { orgs: newOrgs(change.orgs, withToken, inUse), image: false } : null,
    requester: {
      place: place && { member: place.member, role: place.role },
      otherPending,
      approvedBefore: inUse && inUse.filter((environment) => environment.requestedByUserId === requestedByUserId).length,
    },
    workspace: place && { name: place.name },
  };
}
