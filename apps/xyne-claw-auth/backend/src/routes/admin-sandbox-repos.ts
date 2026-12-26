import { Prisma } from "@prisma/client";
import { Router, type Request } from "express";
import { DEFAULT_REPO_CONFIGS, isSharedSandboxProfileKey } from "xyne-claw-shared";
import { asyncHandler, badRequest, notFound, ok } from "../lib/http.js";
import { getOrgId, getRequesterId } from "../middleware/agent-acl.js";
import { sandboxRepoConfigRepository } from "../repositories/index.js";
import {
  SANDBOX_REPO_KEY_PATTERN,
  builtInsFor,
  loadEffectiveRepoConfigs,
  parseRepoSetupConfigForSave,
  templateDiskRecord,
} from "../lib/sandbox-repo-configs.js";
import { createLogger } from "../logger.js";
import { writeAuditLog } from "../lib/audit.js";

const log = createLogger("admin-sandbox-repos");

export const adminSandboxReposRouter = Router();

/** Every route works on the session's org (x-org-id) only. */
function sessionOrgId(req: Request): string {
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("x-org-id is required");
  return orgId;
}

function auditRepoConfig(
  actorUserId: string | null,
  key: string,
  action: "saved" | "deleted",
  before: { config: unknown; enabled: boolean } | null,
  after: { config: unknown; enabled: boolean } | null,
): void {
  void writeAuditLog({
    ...(actorUserId ? { actorUserId } : {}),
    eventType: "AGENT_CONFIG_UPDATED",
    targetId: `sandbox-repo:${key}`,
    description: `Sandbox repo config "${key}" ${action}`,
    metadata: { kind: "sandboxRepoConfig", key, before, after },
  });
}

adminSandboxReposRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const orgId = sessionOrgId(req);
    const [rows, effective, builtIns] = await Promise.all([sandboxRepoConfigRepository.list(orgId), loadEffectiveRepoConfigs(orgId), builtInsFor(orgId)]);
    const keys = new Set([...Object.keys(builtIns), ...rows.map((row) => row.key)]);
    const data = [...keys].sort().map((key) => {
      const row = rows.find((r) => r.key === key);
      return {
        key,
        source: row ? "database" : "default",
        hasDefault: Object.hasOwn(builtIns, key),
        enabled: row ? row.enabled : true,
        active: key in effective,
        config: row ? row.config : builtIns[key],
        // what an admin adds at the data plane: a built-in as the code has it, whatever the org's edit; null when the org doesn't have it
        ownConfig: Object.hasOwn(DEFAULT_REPO_CONFIGS, key) ? (builtIns[key] ?? null) : (row?.config ?? null),
        updatedAt: row?.updatedAt ?? null,
        updatedByUserId: row?.updatedByUserId ?? null,
        workspaceId: row?.workspaceId ?? null,
      };
    });
    ok(res, data);
  }),
);

adminSandboxReposRouter.put(
  "/:key",
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    if (!SANDBOX_REPO_KEY_PATTERN.test(key)) {
      throw badRequest("key must be lowercase letters, digits, '.', '_' or '-' (max 64 chars)");
    }
    const body = (req.body ?? {}) as { config?: unknown; enabled?: unknown; workspaceId?: unknown };
    if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw badRequest("enabled must be a boolean");
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
    const orgId = sessionOrgId(req);
    const builtIn = Object.hasOwn(DEFAULT_REPO_CONFIGS, key);
    const builtIns = await builtInsFor(orgId);
    if (builtIn && !Object.hasOwn(builtIns, key)) throw notFound(`no sandbox profile "${key}"`);
    const previous = await sandboxRepoConfigRepository.find(orgId, key);
    // a stored row with no workspace owner; an org's edit of a built-in never puts a template on record
    const ownerless = !builtIn && (previous ? !previous.workspaceId : !workspaceId);
    const parsed = parseRepoSetupConfigForSave(body.config, key, await templateDiskRecord(orgId, key), ownerless, builtIns);
    if (!parsed.ok) throw badRequest(`invalid config — ${parsed.error}`);
    // a shared read-only sandbox's key is only ever a built-in, never a workspace's own profile
    if (!builtIn && isSharedSandboxProfileKey(key)) {
      throw badRequest(`"${key}" is kept for the shared read-only sandbox's built-in profile`);
    }
    // A new non-built-in profile must belong to a workspace, or it shows nowhere.
    if (!workspaceId && !builtIn && !previous) {
      throw badRequest("workspaceId is required for a new sandbox profile");
    }
    const requesterId = getRequesterId(req) ?? null;
    // Only a row with no workspace owner overrides a built-in. An older workspace profile under this
    // key is ignored, and so would this save be if it were written into that row.
    if (builtIn && previous?.workspaceId) {
      throw badRequest(`built-in "${key}" cannot be overridden while an older workspace profile holds its key; delete that stored row first`);
    }
    const row = await sandboxRepoConfigRepository.upsert(
      orgId,
      key,
      parsed.config as unknown as Prisma.InputJsonValue,
      body.enabled ?? true,
      requesterId,
      // a built-in's override is the org's: it never gets a workspace owner
      { workspaceId: builtIn ? null : workspaceId || null },
    );
    log.info(`[admin-sandbox-repos] ${requesterId ?? "unknown"} saved "${key}" (enabled=${row.enabled})`);
    auditRepoConfig(
      requesterId,
      key,
      "saved",
      previous ? { config: previous.config, enabled: previous.enabled } : null,
      { config: row.config, enabled: row.enabled },
    );
    ok(res, row);
  }),
);

/** Backfill: give unowned rows a workspace. Dry run unless dryRun is false. */
adminSandboxReposRouter.post(
  "/assign-workspace",
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as { workspaceId?: unknown; keys?: unknown; dryRun?: unknown };
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
    if (!workspaceId) throw badRequest("workspaceId is required");
    if (body.keys !== undefined && !(Array.isArray(body.keys) && body.keys.every((k) => typeof k === "string"))) {
      throw badRequest("keys must be an array of strings");
    }
    const dryRun = body.dryRun !== false;
    const orgId = sessionOrgId(req);
    // Built-in overrides apply to the whole org, so they never need a workspace.
    const keys = (await sandboxRepoConfigRepository.listUnowned(orgId, body.keys as string[] | undefined))
      .map((row) => row.key)
      .filter((key) => !(key in DEFAULT_REPO_CONFIGS));
    if (!dryRun && keys.length > 0) await sandboxRepoConfigRepository.assignWorkspace(orgId, keys, workspaceId);
    log.info(`[admin-sandbox-repos] ${getRequesterId(req) ?? "unknown"} assign-workspace ${workspaceId} dryRun=${dryRun} keys=${keys.join(",")}`);
    ok(res, { dryRun, workspaceId, keys });
  }),
);

adminSandboxReposRouter.delete(
  "/:key",
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    if (!SANDBOX_REPO_KEY_PATTERN.test(key)) throw notFound(`no stored config for "${key}"`);
    const orgId = sessionOrgId(req);
    let removed;
    try {
      removed = await sandboxRepoConfigRepository.delete(orgId, key);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
        throw notFound(`no stored config for "${key}"`);
      }
      throw err;
    }
    const requesterId = getRequesterId(req) ?? null;
    log.info(`[admin-sandbox-repos] ${requesterId ?? "unknown"} deleted stored config "${key}"`);
    auditRepoConfig(requesterId, key, "deleted", { config: removed.config, enabled: removed.enabled }, null);
    ok(res, { key, revertedToDefault: Object.hasOwn(await builtInsFor(orgId), key) });
  }),
);
