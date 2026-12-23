import { Router, type NextFunction, type Request, type Response } from "express";
import { DEFAULT_REPO_CONFIGS, type RepoSetupConfig } from "xyne-claw-shared";
import { asyncHandler, badRequest, notFound, ok } from "../lib/http.js";
import { isOrgAdmin } from "../middleware/agent-acl.js";
import { loadProfiles, setProfileEnabled } from "../lib/sandbox-profile-store.js";
import { loadEffectiveRepoConfigs, parseRepoSetupConfig } from "../lib/sandbox-repo-configs.js";
import { listSandboxTemplates } from "../lib/sandbox-templates.js";
import { switchedByMemberOrRefuse } from "../lib/sandbox-environment/requests.js";
import { passedOnPasskeyProof } from "../lib/admin-passkey.js";
import { resolveWorkspaceOrg, spacesWorkspaceFacts } from "../lib/spaces-mapping.js";
import { writeAuditLog } from "../lib/audit.js";
import { createLogger } from "../logger.js";
import { checked, guard } from "../acl/guard.js";
import { orgAdminActor, spacesUserOrg } from "../acl/policies/sandbox-profile.js";
import { enterAs, principalOf, type Principal } from "../acl/principal.js";

const log = createLogger("sandbox-profiles-internal");

/**
 * Spaces → sandbox profiles (Spaces service assertion). Every row is one org's (the org of the Spaces user or
 * workspace), and a workspace's profile is reachable only with that workspaceId. A built-in's row is that org's. Every
 * profile row is the vault's: each read and write is one data plane call (lib/sandbox-profile-store.ts), and fails when
 * it can't be reached. No config is written here: that takes a request another admin of the org approves
 * (admin-sandbox-environment-requests.ts). Nor is one reset.
 *
 * A switch, on or off, runs as its actor, who must be an org admin of the org they act in (checked here, not only by
 * Spaces), and, for a workspace's profile, a member of that workspace. It takes that admin's passkey for exactly that
 * switch, which their browser made and Spaces passes on unchanged: claw-auth hands it to the data plane as its own admin
 * route does (admin-sandbox-repos.ts), and the data plane checks it is that person's, in their org, for this switch, once.
 */
export const sandboxProfilesInternalRouter = Router();

export interface SandboxProfileRow {
  key: string;
  config: RepoSetupConfig;
  enabled: boolean;
  builtIn: boolean;
  workspaceId: string | null;
  createdByUserId: string | null;
}

const isBuiltIn = (key: string): boolean => Object.hasOwn(DEFAULT_REPO_CONFIGS, key);

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Whether the Spaces user `spacesUserId` is an org admin of the claw org they act in for `workspaceId`. */
async function isSpacesUserOrgAdmin(spacesUserId: string, workspaceId: string): Promise<boolean> {
  const who = await spacesUserOrg(spacesUserId, workspaceId);
  return !!who && isOrgAdmin(who.userId, who.orgId);
}

/** The workspace's active claw org, its mapping registered or confirmed from what Spaces sent (lib/spaces-mapping.ts). */
async function activeWorkspaceOrg(workspaceId: string, req: Request): Promise<string | null> {
  const mapping = await resolveWorkspaceOrg(workspaceId, spacesWorkspaceFacts(req));
  return mapping.kind === "active" ? mapping.orgId : null;
}

/** The rest of a change runs as its actor (the guard checked them). */
function actAsActor(req: Request, _res: Response, next: NextFunction): void {
  enterAs(req, checked<Principal>(req, "actorUserId"), next);
}

/** The org every change below is made in, and the Claw user who makes it: its actor. */
function actorOf(req: Request): { orgId: string; userId: string } {
  const p = principalOf(req);
  if (p?.kind !== "user" || !p.orgId) throw notFound("no claw org for this user", "sandbox_profile_org_not_found");
  return { orgId: p.orgId, userId: p.userId };
}

/** Built-ins (each on or off, as the org has it) plus the workspace's own rows, disabled ones included. */
sandboxProfilesInternalRouter.get(
  "/",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    const workspaceId = str(req.query["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    const userId = str(req.query["userId"]);
    // a workspace with no (active) org shows the code's built-ins only
    const orgId = userId ? (await spacesUserOrg(userId, workspaceId))?.orgId ?? null : await activeWorkspaceOrg(workspaceId, req);
    const rows = new Map((await loadProfiles(orgId)).rows.map((row) => [row.key, row]));
    const profiles: SandboxProfileRow[] = [];
    for (const [key, config] of Object.entries(DEFAULT_REPO_CONFIGS)) {
      profiles.push({ key, config, enabled: rows.get(key)?.enabled ?? true, builtIn: true, workspaceId: null, createdByUserId: null });
    }
    for (const row of rows.values()) {
      if (isBuiltIn(row.key) || row.workspaceId !== workspaceId) continue;
      const parsed = parseRepoSetupConfig(row.config);
      if (!parsed.ok) continue;
      profiles.push({
        key: row.key,
        config: parsed.config,
        enabled: row.enabled,
        builtIn: false,
        workspaceId: row.workspaceId,
        createdByUserId: row.createdByUserId,
      });
    }
    ok(res, profiles.sort((a, b) => a.key.localeCompare(b.key)));
  }),
);

sandboxProfilesInternalRouter.get(
  "/templates",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    // the deployed templates, plus those the workspace's profiles use
    const workspaceId = str(req.query["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    ok(res, await listSandboxTemplates(await loadEffectiveRepoConfigs(await activeWorkspaceOrg(workspaceId, req), workspaceId)));
  }),
);

// Spaces asks this in the SDLC hub (sdlcSandboxProfiles.ts): whether to show someone a profile's
// setup commands and its raw config tab, whether to list the profiles that are switched off, and
// whether to offer them a profile's switch, which POST /:key/enabled takes from the same person.
// Yes only for an org admin of the Claw org they act in for the workspace. The switch takes their
// passkey too, and a change of a profile is a request another admin approves with theirs, on
// claw-auth's own routes.
sandboxProfilesInternalRouter.get(
  "/claw-admin",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    const userId = str(req.query["userId"]);
    if (!userId) throw badRequest("userId is required");
    ok(res, { isAdmin: await isSpacesUserOrgAdmin(userId, str(req.query["workspaceId"])) });
  }),
);

// A switch through Spaces (the Environments page), on or off: { actorUserId, workspaceId, enabled }, with the actor's
// passkey for sandbox-profile-enable (on) or sandbox-profile-disable (off) on the key in x-claw-admin-passkey, as their
// browser made it. Spaces tells its open pages once it answers.
sandboxProfilesInternalRouter.post(
  "/:key/enabled",
  guard({ who: ["service:xyne-spaces"], body: { actorUserId: orgAdminActor }, required: ["actorUserId"] }),
  actAsActor,
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workspaceId = str(body["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    const enabled = body["enabled"];
    if (typeof enabled !== "boolean") throw badRequest("enabled must be a boolean");
    // none: refused before anything is read
    const passkey = passedOnPasskeyProof(req);
    // The org is the actor's: the guard checked they are an org admin of it.
    const { orgId, userId } = actorOf(req);
    const row = (await loadProfiles(orgId)).rows.find((candidate) => candidate.key === key);
    // a workspace's own row, or 404: a key from another workspace or org must look missing
    if (!isBuiltIn(key) && row?.workspaceId !== workspaceId) throw notFound(`no sandbox profile "${key}"`, "sandbox_profile_not_found");
    await switchedByMemberOrRefuse({ key, workspaceId: row?.workspaceId ?? null }, userId);
    // on or off, the data plane checks the passkey (sandbox-profile-enable or sandbox-profile-disable, on this key) is this person's
    const switched = await setProfileEnabled({ actor: { org: orgId, user: userId }, passkey, key, enabled });
    log.info(`[sandbox-profiles] ${userId} switched "${key}" ${enabled ? "on" : "off"} (org ${orgId}, through Spaces)`);
    void writeAuditLog({
      actorUserId: userId,
      eventType: "AGENT_CONFIG_UPDATED",
      targetId: `sandbox-repo:${key}`,
      description: `Sandbox profile "${key}" switched ${enabled ? "on" : "off"}`,
      metadata: { kind: "sandboxRepoConfig", key, before: { enabled: row?.enabled ?? true }, after: { enabled } },
    });
    ok(res, switched);
  }),
);
