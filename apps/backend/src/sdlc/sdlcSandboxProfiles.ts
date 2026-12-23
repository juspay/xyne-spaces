import type {
  SandboxProfileConfig,
  SdlcSandboxProfile,
  SdlcSandboxProfileList,
} from '@xyne/shared';
import { AppError } from '@/middleware/errorHandler';
import {
  isClawAdminUser,
  listClawSandboxProfiles,
  // saveClawSandboxProfile, // DISABLED with createSandboxProfile / updateSandboxProfile below
  setClawSandboxProfileEnabled,
  type ClawSandboxProfile,
} from '@/services/clawSandboxProfilesService';
// DISABLED with createSandboxProfile below. sandboxProfileRepoAddress.ts was removed with it; to turn the
// feature back on, restore it from commit e4aeee1de0 (git show e4aeee1de0:apps/backend/src/sdlc/sandboxProfileRepoAddress.ts).
// import { profileRepoAddress } from './sandboxProfileRepoAddress';
import { notifySdlcResourceChanged } from './sdlcResourceChanged';
import type { SdlcActor } from './types';
import type { Db } from '@/database/db';
// import { sdlcVcs } from './vcs'; // DISABLED with createSandboxProfile below

export interface SandboxProfileRoles {
  /** A Claw org admin, in claw-auth's word, of the org the actor acts in for this workspace. */
  clawAdmin: boolean;
}

/**
 * Only a Claw org admin is offered a profile's switch here, and sees its setup commands; the switch itself, on or off,
 * takes their passkey, which their browser sends with it and Spaces passes on to claw-auth (setSandboxProfileEnabled).
 * An SDLC admin or a hub admin is not offered it. A built-in, or this workspace's own profile (claw-auth lists no
 * other).
 */
export function canEditProfile(
  roles: SandboxProfileRoles,
  actor: SdlcActor,
  profile: ClawSandboxProfile
): boolean {
  return roles.clawAdmin && (profile.builtIn || profile.workspaceId === actor.workspaceId);
}

async function loadRoles(actor: SdlcActor): Promise<SandboxProfileRoles> {
  return { clawAdmin: await isClawAdminUser(actor.userId, actor.workspaceId) };
}

// Setup commands stay with editors, as the claw-auth raw config route did.
function overview(config: SandboxProfileConfig): SandboxProfileConfig {
  const {
    slug,
    name,
    description,
    repoUrl,
    defaultBranch,
    workDir,
    template,
    sessionTimeoutMs,
    idleTimeoutMs,
  } = config;
  return {
    slug,
    name,
    description,
    ...(repoUrl ? { repoUrl } : {}),
    defaultBranch,
    workDir,
    template,
    ...(sessionTimeoutMs ? { sessionTimeoutMs } : {}),
    ...(idleTimeoutMs ? { idleTimeoutMs } : {}),
    steps: [],
  };
}

export async function listSandboxProfiles(
  _db: Db,
  actor: SdlcActor
): Promise<SdlcSandboxProfileList> {
  const [roles, profiles] = await Promise.all([
    loadRoles(actor),
    listClawSandboxProfiles(actor.workspaceId),
  ]);
  const rows: SdlcSandboxProfile[] = profiles.map((profile) => {
    const canEdit = canEditProfile(roles, actor, profile);
    return {
      key: profile.key,
      config: canEdit ? profile.config : overview(profile.config),
      enabled: profile.enabled,
      builtIn: profile.builtIn,
      canEdit,
    };
  });
  // DISABLED: creating a profile from SDLC is off (see createSandboxProfile), so no repo offers it.
  // const anyRepo = roles.clawAdmin || roles.sdlcAdmin;
  // canCreateRepoIds: repos.filter((repo) => anyRepo || adminRepoIds.has(repo.id)).map((repo) => repo.id),
  return { profiles: rows, canCreateRepoIds: [] };
}

async function editableProfile(actor: SdlcActor, key: string): Promise<ClawSandboxProfile> {
  const [roles, profiles] = await Promise.all([
    loadRoles(actor),
    listClawSandboxProfiles(actor.workspaceId),
  ]);
  const profile = profiles.find((candidate) => candidate.key === key);
  if (!profile) throw new AppError('Sandbox profile not found', 404);
  if (!canEditProfile(roles, actor, profile))
    throw new AppError('You cannot edit this sandbox profile', 403);
  return profile;
}

// DISABLED: creating and editing sandbox profiles from SDLC is turned off until it is done properly.
// A profile's repositories (repoUrl and every auxRepos entry) go on its sandboxes' signed git list,
// and git-gateway serves that list with its own login. So a hub admin could put any repository the
// gateway's login reaches on a profile and clone or push it. To turn this back on: a profile change
// by anyone but a Claw admin must wait for a Claw admin's approval (like MCP servers), and auxRepos
// must be limited to repositories the actor is allowed to use. Until then profiles are made in
// claw-auth's admin pages only.
const PROFILE_CHANGES_OFF =
  'A sandbox profile is made or changed only by a request that another admin of your organization approves; ask one of them';

export async function createSandboxProfile(
  _db: Db,
  _actor: SdlcActor,
  _input: { repoId: string; key: string; config: SandboxProfileConfig }
): Promise<void> {
  throw new AppError(PROFILE_CHANGES_OFF, 403);
}
/* DISABLED (see the note above createSandboxProfile). The code as it was:
export async function createSandboxProfile(
  db: Db,
  actor: SdlcActor,
  input: { repoId: string; key: string; config: SandboxProfileConfig }
): Promise<void> {
  const { roles, repos, adminRepoIds } = await loadRoles(db, actor);
  const repo = repos.find((candidate) => candidate.id === input.repoId);
  if (!repo) throw new AppError('SDLC repository not found', 404);
  if (!roles.clawAdmin && !roles.sdlcAdmin && !adminRepoIds.has(repo.id)) {
    throw new AppError('Hub admin access to this repository is required', 403);
  }
  // The repo row decides the URL, so a profile can't be pointed at another hub's repo. A repository
  // registered by its browse link gets its clone address here: a profile holds a clone address.
  const repoUrl = profileRepoAddress(repo, (url) => sdlcVcs.parseRepositoryUrl(url));
  await saveClawSandboxProfile(input.key, {
    config: { ...input.config, repoUrl },
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    create: true,
  });
  notifySdlcResourceChanged('environments', { workspaceId: actor.workspaceId });
}
*/

// DISABLED: see the note above createSandboxProfile.
export async function updateSandboxProfile(
  _db: Db,
  _actor: SdlcActor,
  _key: string,
  _config: SandboxProfileConfig
): Promise<void> {
  throw new AppError(PROFILE_CHANGES_OFF, 403);
}
/* DISABLED (see the note above createSandboxProfile). The code as it was:
export async function updateSandboxProfile(
  db: Db,
  actor: SdlcActor,
  key: string,
  config: SandboxProfileConfig
): Promise<void> {
  const profile = await editableProfile(db, actor, key);
  await saveClawSandboxProfile(key, {
    // The stored repoUrl wins; undefined (a no-repo built-in) drops out of the JSON body.
    config: { ...config, repoUrl: profile.config.repoUrl },
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    create: false,
  });
  notifySdlcResourceChanged('environments', { workspaceId: actor.workspaceId });
}
*/

// Turning a profile on puts its repositories on signed lists again, turning it off takes them from every run, and a
// reset changes what its runs use: each takes the passkey of an admin of the Claw org, for exactly that, which the
// Environments page asks for. A switch comes through here with it: Spaces passes it on to claw-auth unchanged, and
// claw-auth's data plane checks it. A reset goes to claw-auth itself (admin-sandbox-repos.ts).
const PASSKEY_NEEDED =
  'This needs your passkey, which the Environments page asks for. Reload the page, then try again';

/**
 * A profile switched on or off by a Claw org admin (editableProfile), with `passkey`, the x-claw-admin-passkey header
 * their browser sent, passed on unchanged for this call only (never kept). claw-auth checks them again, and that they
 * are a member of the profile's workspace; its data plane checks the passkey is theirs, for exactly this switch. Every
 * open Environments page of the workspace is then told to read the list again.
 */
export async function setSandboxProfileEnabled(
  _db: Db,
  actor: SdlcActor,
  key: string,
  enabled: boolean,
  passkey: string | undefined
): Promise<void> {
  await editableProfile(actor, key);
  if (!passkey) throw new AppError(PASSKEY_NEEDED, 403);
  await setClawSandboxProfileEnabled(
    key,
    { enabled, workspaceId: actor.workspaceId, actorUserId: actor.userId },
    passkey
  );
  notifySdlcResourceChanged('environments', { workspaceId: actor.workspaceId });
}

/** See the note above setSandboxProfileEnabled. */
export async function resetSandboxProfile(
  _db: Db,
  _actor: SdlcActor,
  _key: string
): Promise<void> {
  throw new AppError(PASSKEY_NEEDED, 403);
}
