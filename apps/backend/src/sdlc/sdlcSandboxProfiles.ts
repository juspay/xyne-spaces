import type {
  SandboxProfileConfig,
  SdlcSandboxProfile,
  SdlcSandboxProfileList,
} from '@xyne/shared';
import { AppError } from '@/middleware/errorHandler';
import {
  isClawAdminUser,
  listClawSandboxProfiles,
  turnOffClawSandboxProfile,
  type ClawSandboxProfile,
} from '@/services/clawSandboxProfilesService';
import { notifySdlcResourceChanged } from './sdlcResourceChanged';
import type { SdlcActor } from './types';
import type { Db } from '@/database/db';

export interface SandboxProfileRoles {
  /** A Claw org admin, in claw-auth's word, of the org the actor acts in for this workspace. */
  clawAdmin: boolean;
}

/**
 * Only a Claw org admin edits a profile here: switches it off, and sees its setup commands. That is the same
 * person claw-auth's own route takes the switch from (orgAdminActor); an SDLC admin or a hub admin is not offered
 * it. A built-in, or this workspace's own profile (claw-auth lists no other).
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
      overridden: profile.overridden,
      resetTurnsOn: profile.resetTurnsOn,
      canEdit,
    };
  });
  // no profile is made here (see createSandboxProfile), so no repo offers it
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

// No profile is made or edited here. A profile's repositories (repoUrl and every auxRepos entry) go on its
// sandboxes' signed git list, and git-gateway serves that list with its own login. So a new profile, and every
// change of one, is a request that another admin of the Claw org approves with a passkey (claw-auth
// admin-sandbox-environment-requests.ts; the Environments page sends it there). claw-auth takes no other write.
const PROFILE_CHANGES_OFF =
  'A sandbox profile is made or changed only by a request that another admin of your organization approves; ask one of them';

export async function createSandboxProfile(
  _db: Db,
  _actor: SdlcActor,
  _input: { repoId: string; key: string; config: SandboxProfileConfig }
): Promise<void> {
  throw new AppError(PROFILE_CHANGES_OFF, 403);
}

/** See the note above createSandboxProfile. */
export async function updateSandboxProfile(
  _db: Db,
  _actor: SdlcActor,
  _key: string,
  _config: SandboxProfileConfig
): Promise<void> {
  throw new AppError(PROFILE_CHANGES_OFF, 403);
}

// Turning a profile on puts its repositories on signed lists again, and a reset changes what its runs use: both take the
// passkey of an admin of the Claw org. Their browser gives it to claw-auth itself (the Environments page, claw-auth
// admin-sandbox-repos.ts), so neither comes through here any more.
const PASSKEY_NEEDED =
  'This needs your passkey, which the Environments page asks for. Reload the page, then try again';

/** Off only: see the note above. */
export async function setSandboxProfileEnabled(
  _db: Db,
  actor: SdlcActor,
  key: string,
  enabled: boolean
): Promise<void> {
  await editableProfile(actor, key);
  if (enabled) throw new AppError(PASSKEY_NEEDED, 403);
  await turnOffClawSandboxProfile(key, {
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
  });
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
