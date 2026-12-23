/**
 *
 * Human explanation of this file :
 *
 * an org admin's sandbox profile page (mounted behind requireAuth + requireOrgAdmin). Every call is for the session's
 * own org and no other: its rows, and its switch of a built-in, which counts for that org only. Every row is the vault's:
 * each read and write here is one call to the data plane, through lib/sandbox-profile-store.ts, and fails when it can't
 * be reached.
 *
 *   GET  /              -> every profile: the built-ins from code, the rows, and whether each is active
 *   POST /:key/enabled  -> { enabled }: switch a profile on or off, whatever made it, with the admin's passkey for
 *                          `sandbox-profile-enable` (on) or `sandbox-profile-disable` (off) on the key. A workspace's
 *                          profile only by a member of that workspace; a built-in by any admin, for the org
 *   POST /:key/reset    -> a built-in back to its version in code, with their passkey for `sandbox-profile-reset`
 *
 * claw-auth only hands a passkey on: the data plane checks it in the call that acts, and whether its person is an admin
 * of the org. Nothing else changes here. A profile's config changes only with a request that another admin of the org
 * approves (admin-sandbox-environment-requests.ts, from the Environments page in Spaces), and no row is ever
 * deleted.
 */
import { Router } from "express";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { asyncHandler, badRequest, notFound, ok } from "../lib/http.js";
import { requireRequester, requireSessionOrg } from "../middleware/agent-acl.js";
import { loadProfiles, resetProfile, setProfileEnabled, type ProfileRow } from "../lib/sandbox-profile-store.js";
import { adminPasskeyActor } from "../lib/admin-passkey.js";
import { switchedByMemberOrRefuse } from "../lib/sandbox-environment/requests.js";
import { SANDBOX_REPO_KEY_PATTERN, effectiveRepoConfigsFromRows } from "../lib/sandbox-repo-configs.js";
import { createLogger } from "../logger.js";
import { writeAuditLog } from "../lib/audit.js";
import { guard } from "../acl/guard.js";
import { admin } from "../acl/policies/org.js";

const log = createLogger("admin-sandbox-repos");

export const adminSandboxReposRouter = Router();

adminSandboxReposRouter.get(
  "/",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req, res) => {
    const orgId = requireSessionOrg(req);
    const { rows } = await loadProfiles(orgId);
    const effective = effectiveRepoConfigsFromRows(orgId, rows);
    const keys = new Set([...Object.keys(DEFAULT_REPO_CONFIGS), ...rows.map((row) => row.key)]);
    const data = [...keys].sort().map((key) => {
      const row = rows.find((r) => r.key === key);
      return {
        key,
        // a row that only says a built-in is switched off changes nothing else of it
        source: row && !row.offMark ? "database" : "default",
        hasDefault: key in DEFAULT_REPO_CONFIGS,
        enabled: row ? row.enabled : true,
        active: key in effective,
        config: row ? row.config : DEFAULT_REPO_CONFIGS[key],
        updatedAt: row?.updatedAt ?? null,
        updatedByUserId: row?.updatedByUserId ?? null,
        workspaceId: row?.workspaceId ?? null,
        generated: row?.generated ?? false,
      };
    });
    ok(res, data);
  }),
);

/** The org's row of the profile a call names; 404 when the org has none by that name. */
async function profileRow(orgId: string, key: string): Promise<ProfileRow | undefined> {
  if (!SANDBOX_REPO_KEY_PATTERN.test(key)) throw notFound(`no sandbox profile "${key}"`);
  const row = (await loadProfiles(orgId)).rows.find((candidate) => candidate.key === key);
  if (!row && !Object.hasOwn(DEFAULT_REPO_CONFIGS, key)) throw notFound(`no sandbox profile "${key}"`);
  return row;
}

adminSandboxReposRouter.post(
  "/:key/enabled",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const { enabled, ...other } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof enabled !== "boolean") throw badRequest("enabled must be a boolean");
    if (Object.keys(other).length > 0) throw badRequest("only enabled can be changed here; ask for any other change in Spaces, Environments");
    const requesterId = requireRequester(req);
    const orgId = requireSessionOrg(req);
    const row = await profileRow(orgId, key);
    await switchedByMemberOrRefuse({ key, workspaceId: row?.workspaceId ?? null }, requesterId);
    // on or off, the data plane checks the passkey (sandbox-profile-enable or sandbox-profile-disable, on this key)
    const switched = await setProfileEnabled({ ...(await adminPasskeyActor(req)), key, enabled });
    log.info(`[admin-sandbox-repos] ${requesterId} switched "${key}" ${enabled ? "on" : "off"}`);
    void writeAuditLog({
      actorUserId: requesterId,
      eventType: "AGENT_CONFIG_UPDATED",
      targetId: `sandbox-repo:${key}`,
      description: `Sandbox profile "${key}" switched ${enabled ? "on" : "off"}`,
      metadata: { kind: "sandboxRepoConfig", key, before: { enabled: row?.enabled ?? true }, after: { enabled } },
    });
    ok(res, switched);
  }),
);

adminSandboxReposRouter.post(
  "/:key/reset",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req, res) => {
    const key = String(req.params["key"] ?? "");
    const requesterId = requireRequester(req);
    const row = await profileRow(requireSessionOrg(req), key);
    if (!Object.hasOwn(DEFAULT_REPO_CONFIGS, key)) throw badRequest("only a built-in sandbox profile can be reset");
    const who = await adminPasskeyActor(req);
    // with no row it is the version in code already
    if (row) await resetProfile({ ...who, key });
    log.info(`[admin-sandbox-repos] ${requesterId} reset "${key}" to its version in code`);
    void writeAuditLog({
      actorUserId: requesterId,
      eventType: "AGENT_CONFIG_UPDATED",
      targetId: `sandbox-repo:${key}`,
      description: `Sandbox profile "${key}" reset to its version in code`,
      metadata: { kind: "sandboxRepoConfig", key, before: { enabled: row?.enabled ?? true, workspaceId: row?.workspaceId ?? null }, after: { enabled: true } },
    });
    ok(res, { key });
  }),
);
