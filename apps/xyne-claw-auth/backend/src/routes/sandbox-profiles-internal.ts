import { Prisma } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { DEFAULT_REPO_CONFIGS, isSharedSandboxProfileKey, type RepoSetupConfig } from "xyne-claw-shared";
import { asyncHandler, badRequest, conflict, notFound, ok } from "../lib/http.js";
import { isOrgAdmin } from "../middleware/agent-acl.js";
import { prisma } from "../db.js";
import { sandboxRepoConfigRepository } from "../repositories/index.js";
import {
  SANDBOX_REPO_KEY_PATTERN,
  loadEffectiveRepoConfigs,
  loadRuntimeRepoConfigs,
  parseRepoSetupConfigForSave,
  parseStoredRepoSetupConfig,
  sameRepoConfig,
  templateDiskRecord,
} from "../lib/sandbox-repo-configs.js";
import { listSandboxTemplates } from "../lib/sandbox-templates.js";
import { workspaceOrgId } from "../lib/workspace-org.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import { admin } from "../acl/policies/org.js";
import { enterAs, principalOf, type Principal } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";

const log = createLogger("sandbox-profiles-internal");

/**
 * Spaces → sandbox profile editor (Spaces service assertion). Every row is one org's (the org of the
 * Spaces user or workspace), and a workspace's profile is reachable only with that workspaceId. An
 * org's edit of a built-in is that org's. A change runs as its actor, who must be an org admin of the
 * org they act in (checked here, not only by Spaces).
 */
export const sandboxProfilesInternalRouter = Router();

export interface SandboxProfileRow {
  key: string;
  config: RepoSetupConfig;
  enabled: boolean;
  builtIn: boolean;
  /** A built-in whose stored copy (this org's) differs from the code version. */
  overridden: boolean;
  workspaceId: string | null;
  createdByUserId: string | null;
}

const isBuiltIn = (key: string): boolean => Object.hasOwn(DEFAULT_REPO_CONFIGS, key);

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The claw user and org a Spaces user acts as in `workspaceId`: their Spaces identity there (one per
 * workspace membership; any workspace when none is named), else a claw user by that id in its own org.
 */
async function spacesUserOrg(spacesUserId: string, workspaceId: string): Promise<{ userId: string; orgId: string } | null> {
  const identity = await prisma.userSurfaceIdentity.findFirst({
    where: {
      surfaceId: "spaces",
      surfaceUserId: spacesUserId,
      status: "ACTIVE",
      userId: { not: null },
      ...(workspaceId ? { surfaceWorkspaceId: workspaceId } : {}),
    },
    select: { userId: true, orgId: true },
    orderBy: { updatedAt: "desc" },
  });
  if (identity?.userId) return { userId: identity.userId, orgId: identity.orgId };
  const user = await prisma.user.findUnique({ where: { id: spacesUserId }, select: { id: true, orgId: true } });
  return user ? { userId: user.id, orgId: user.orgId } : null;
}

/** Whether the Spaces user `spacesUserId` is an org admin of the claw org they act in for `workspaceId`. */
async function isSpacesUserOrgAdmin(spacesUserId: string, workspaceId: string): Promise<boolean> {
  const who = await spacesUserOrg(spacesUserId, workspaceId);
  return !!who && isOrgAdmin(who.userId, who.orgId);
}

const actors = new WeakMap<Request, Principal>();

/** The policy on a change's `actorUserId`: an org admin of the claw org they act in (for the body's workspace). */
async function orgAdminActor(_p: Principal, actorUserId: string, req: Request): Promise<boolean> {
  const who = await spacesUserOrg(actorUserId, str((req.body as Record<string, unknown> | undefined)?.["workspaceId"]));
  if (!who) return false;
  const actor = await userPrincipal(who.userId, who.orgId, [actorUserId]);
  if (!(await admin(actor))) return false;
  actors.set(req, actor);
  return true;
}

/** The rest of a change runs as its actor (the guard checked them). */
function actAsActor(req: Request, _res: Response, next: NextFunction): void {
  const actor = actors.get(req);
  if (!actor) throw new Error("sandbox-profiles: no checked actor");
  enterAs(req, actor, next);
}

/** The org every change below is made in: its actor's. */
function actorOrgId(req: Request): string {
  const p = principalOf(req);
  if (p?.kind !== "user" || !p.orgId) throw notFound("no claw org for this user", "sandbox_profile_org_not_found");
  return p.orgId;
}

/** Built-ins (with the org's override, if any) plus the workspace's own rows, disabled ones included. */
sandboxProfilesInternalRouter.get(
  "/",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    const workspaceId = str(req.query["workspaceId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    const userId = str(req.query["userId"]);
    // a workspace with no org shows the code's built-ins only
    const orgId = userId ? (await spacesUserOrg(userId, workspaceId))?.orgId ?? null : await workspaceOrgId(workspaceId);
    const rows = new Map((orgId ? await sandboxRepoConfigRepository.list(orgId) : []).map((row) => [row.key, row]));
    const profiles: SandboxProfileRow[] = [];
    for (const [key, builtIn] of Object.entries(DEFAULT_REPO_CONFIGS)) {
      // only a row with no workspace owner overrides a built-in; a workspace's own row under that key is ignored
      const stored = rows.get(key);
      const row = stored && !stored.workspaceId ? stored : undefined;
      const parsed = row ? parseStoredRepoSetupConfig(row.config) : undefined;
      const config = parsed?.ok ? parsed.config : builtIn;
      profiles.push({
        key,
        config,
        enabled: row?.enabled ?? true,
        builtIn: true,
        overridden: !sameRepoConfig(config, builtIn),
        workspaceId: null,
        createdByUserId: null,
      });
    }
    for (const row of rows.values()) {
      if (isBuiltIn(row.key) || row.workspaceId !== workspaceId) continue;
      // addresses cleaned as everywhere stored rows are read, so what Spaces shows and sends back on an edit is clean
      const parsed = parseStoredRepoSetupConfig(row.config);
      if (!parsed.ok) continue;
      profiles.push({
        key: row.key,
        config: parsed.config,
        enabled: row.enabled,
        builtIn: false,
        overridden: false,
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
    // the workspace's org when Spaces names one; else every template a profile uses (the runtime's set)
    const workspaceId = str(req.query["workspaceId"]);
    const configs = workspaceId
      ? await loadEffectiveRepoConfigs(await workspaceOrgId(workspaceId))
      : await loadRuntimeRepoConfigs();
    ok(res, await listSandboxTemplates(configs));
  }),
);

// Spaces asks this before letting someone re-enable a profile or edit one: an org admin of the
// user's org. A change is made for that org only, a built-in's included.
sandboxProfilesInternalRouter.get(
  "/claw-admin",
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req, res) => {
    const userId = str(req.query["userId"]);
    if (!userId) throw badRequest("userId is required");
    ok(res, { isAdmin: await isSpacesUserOrgAdmin(userId, str(req.query["workspaceId"])) });
  }),
);

/** The org's row for a workspace's own profile, or 404: a key from another workspace or org must look missing. */
async function ownedRow(orgId: string, key: string, workspaceId: string) {
  const row = await sandboxRepoConfigRepository.find(orgId, key);
  if (!isBuiltIn(key) && (!row || row.workspaceId !== workspaceId)) {
    throw notFound(`no sandbox profile "${key}"`, "sandbox_profile_not_found");
  }
  // A workspace's own row saved under this key before it became a built-in. It is ignored everywhere,
  // and writing the built-in's override into it would be ignored too, so say so instead.
  if (isBuiltIn(key) && row?.workspaceId) {
    throw conflict(
      `built-in sandbox profile "${key}" cannot be changed while an older workspace profile holds its key; reset the built-in first (that removes the old row)`,
      "sandbox_profile_key_held",
    );
  }
  return row;
}

sandboxProfilesInternalRouter.put(
  "/:key",
  guard({ who: ["service:xyne-spaces"], body: { actorUserId: orgAdminActor }, required: ["actorUserId"] }),
  actAsActor,
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workspaceId = str(body["workspaceId"]);
    const actorUserId = str(body["actorUserId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    const orgId = actorOrgId(req);
    // A shared read-only sandbox is one disk for every org, so its list is never one org's to change.
    if (body["create"] !== true && isBuiltIn(key) && isSharedSandboxProfileKey(key)) {
      throw badRequest(`"${key}" is the shared read-only sandbox's profile and is the same for every org`, "sandbox_profile_shared");
    }
    // An org's edit of a built-in is stored with no workspace owner, but it never puts a template on
    // record: what a disk holds is the code's, so the save is checked as a workspace's own (ownerless false).
    const parsed = parseRepoSetupConfigForSave(body["config"], key, await templateDiskRecord(orgId, key), false);
    if (!parsed.ok) throw badRequest(`invalid config — ${parsed.error}`, "invalid_config");
    const config = parsed.config as unknown as Prisma.InputJsonValue;

    if (body["create"] === true) {
      if (!SANDBOX_REPO_KEY_PATTERN.test(key)) {
        throw badRequest("key must be lowercase letters, digits, '.', '_' or '-' (max 64 chars)");
      }
      // The runtime's cache holds every org's workspace profiles in one map, so a key is still taken
      // when any org has it; it may belong to another workspace or org.
      const taken = conflict(`sandbox profile key "${key}" is already taken`, "sandbox_profile_exists");
      // a shared read-only sandbox's key is never a workspace's own profile, built-in yet or not
      if (isBuiltIn(key) || isSharedSandboxProfileKey(key) || (await sandboxRepoConfigRepository.keyTakenInAnyOrg(key))) {
        throw taken;
      }
      const row = await sandboxRepoConfigRepository.create(orgId, key, config, workspaceId, actorUserId).catch((err) => {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw taken;
        throw err;
      });
      log.info(`[sandbox-profiles] ${actorUserId} created "${key}" in ${workspaceId} (org ${orgId})`);
      ok(res, row);
      return;
    }

    const existing = await ownedRow(orgId, key, workspaceId);
    const row = await sandboxRepoConfigRepository.upsert(orgId, key, config, existing?.enabled ?? true, actorUserId);
    log.info(`[sandbox-profiles] ${actorUserId} updated "${key}" (org ${orgId})`);
    ok(res, row);
  }),
);

sandboxProfilesInternalRouter.post(
  "/:key/enabled",
  guard({ who: ["service:xyne-spaces"], body: { actorUserId: orgAdminActor }, required: ["actorUserId"] }),
  actAsActor,
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workspaceId = str(body["workspaceId"]);
    const actorUserId = str(body["actorUserId"]);
    if (!workspaceId) throw badRequest("workspaceId is required");
    if (typeof body["enabled"] !== "boolean") throw badRequest("enabled must be a boolean");
    const enabled = body["enabled"];
    const orgId = actorOrgId(req);
    const existing = await ownedRow(orgId, key, workspaceId);
    log.info(`[sandbox-profiles] ${actorUserId} set "${key}" enabled=${enabled} (org ${orgId})`);
    // A built-in back on with an unedited copy: drop the org's row so code updates reach it again.
    if (enabled && existing && isBuiltIn(key) && sameRepoConfig(existing.config, DEFAULT_REPO_CONFIGS[key])) {
      await sandboxRepoConfigRepository.delete(orgId, key);
      ok(res, { key, enabled });
      return;
    }
    // A built-in with no row yet: "off" has to live somewhere, so store the code version with the flag.
    const row = existing
      ? await sandboxRepoConfigRepository.setEnabled(orgId, key, enabled, actorUserId)
      : await sandboxRepoConfigRepository.upsert(
          orgId,
          key,
          DEFAULT_REPO_CONFIGS[key] as unknown as Prisma.InputJsonValue,
          enabled,
          actorUserId,
        );
    ok(res, row);
  }),
);

/** Built-in only: drop the org's stored copy so the code version applies to it again. */
sandboxProfilesInternalRouter.post(
  "/:key/reset",
  guard({ who: ["service:xyne-spaces"], body: { actorUserId: orgAdminActor }, required: ["actorUserId"] }),
  actAsActor,
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const actorUserId = str(body["actorUserId"]);
    if (!isBuiltIn(key)) throw badRequest("only a built-in sandbox profile can be reset");
    const orgId = actorOrgId(req);
    // the org's override, or an older workspace profile of the org that holds the key (a repair)
    const row = await sandboxRepoConfigRepository.find(orgId, key);
    if (row) await sandboxRepoConfigRepository.delete(orgId, key);
    log.info(`[sandbox-profiles] ${actorUserId} reset "${key}" to built-in (org ${orgId})`);
    ok(res, { key });
  }),
);
