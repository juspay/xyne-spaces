/**
 *
 * Human explanation of this file :
 *
 * POST /claw/api/v1/sessions/:sessionId/git-scope
 *   the runtime calls it right before creating a claim for a profile. claw-auth says whether this
 *   run may have a sandbox of that profile: yes, or a refusal. It sends no list. The runtime then asks the data plane
 *   for the claim's signed bundle (sandbox/seal-for-claim): the vault reads the profile's repos itself (a built-in's
 *   from its own copy, any other from the profile's row) and signs the list for that one claim, by name.
 *   claw-auth signs nothing for a claim and holds no key data for it; the gateway reads only the signed bundle.
 *
 * Who may call : only the runtime, with its signed service proof (requireRuntime) and the run's
 * session token (requireSessionToken), the same guard as the SDLC credentials route.
 *
 * Request  { profile, claimName, namespace, template, endTime }
 * Response { allowed: true }, or an error: 400 bad input, 403 template rule, 404 profile not allowed for this run,
 *          500 the profiles could not be read
 *
 * Checks, all before the data plane is asked: the profile is one this
 * run's workspace may use (built-ins plus its own, switched on), a shared read-only sandbox's profile has no
 * workspace owner, the claim's template is the profile's (or a rotation copy), the template rule, and for an
 * approved environment that the profile row is the one its approval wrote, in its workspace, for a run there
 * (environment-names.ts). The vault checks the row again, with the run's workspace from the run's token (`ws`).
 */
import { Router, type Request, type Response } from "express";
import { errMsg } from "../lib/errors.js";
import { decideGitScope, parseGitScopeRequest, resolveGitScopeRunScope } from "../lib/git-scope-signing.js";
import { environmentBindingProblem } from "../lib/sandbox-environment/environment-names.js";
import { effectiveRepoConfigsFromRows, templateDiskRecordFromRows } from "../lib/sandbox-repo-configs.js";
import { loadProfiles } from "../lib/sandbox-profile-store.js";
import { requireRuntime } from "../lib/service-assertion.js";
import { requireSessionToken } from "../middleware/require-session-token.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";

const log = createLogger("git-scope");
const router = Router();

// Scoped to /git-scope: a bare "/:sessionId" guard shadows other /sessions/:id routes (see routes/mcp.ts).
// both checks run before the handler below; either missing or wrong = refused
router.use("/:sessionId/git-scope", requireRuntime, requireSessionToken);

/**
 * POST /claw/api/v1/sessions/:sessionId/git-scope
 * body { profile, claimName, namespace, template, endTime }  →  200 { allowed: true }
 * 400 bad input · 403 template rule · 404 unknown, disabled, or another workspace's or org's profile.
 * One log line per decision.
 */
router.post("/:sessionId/git-scope", guard({ who: ["run"] }), async (req: Request, res: Response) => {
  const session = req.session!;
  // every refusal is logged with its reason
  const refuse = (status: number, error: string, profile?: string) => {
    log.warn(`[git-scope] refused status=${status} session=${session.sessionId} profile=${profile ?? "-"} reason=${error}`);
    res.status(status).json({ success: false, error });
  };

  // check the body
  const now = Math.floor(Date.now() / 1000);
  const parsed = parseGitScopeRequest(req.body, now);
  if (!parsed.ok) {
    refuse(400, parsed.error);
    return;
  }
  const { request } = parsed;
  try {
    // the run's org and workspace, then the profiles it may use, then decide
    const run = await resolveGitScopeRunScope(session);
    // one read of the org's rows, all the vault's, for all three: the run's profiles, what each template's disk holds,
    // and the approved environments. If the data plane can't be asked this throws, and the claim is refused (500).
    const { rows, environments } = await loadProfiles(run.orgId);
    const configs = effectiveRepoConfigsFromRows(run.orgId, rows, run.workspaceId);
    // An approved environment's name: only the row its approval wrote, in its workspace, for a run there.
    const approved = environments.find((environment) => environment.key === request.profile) ?? null;
    const row = rows.find((candidate) => candidate.key === request.profile);
    if (approved || row?.approvedRequestId) {
      const problem = environmentBindingProblem({ row, approved, runWorkspaceId: run.workspaceId });
      if (problem) {
        refuse(404, `sandbox profile "${request.profile}" is unknown or disabled (${problem})`, request.profile);
        return;
      }
    }
    const decision = decideGitScope({ request, run, configs, now, diskRecord: templateDiskRecordFromRows(run.orgId, rows) });
    if (!decision.ok) {
      refuse(decision.status, decision.error, request.profile);
      return;
    }
    // yes only: the vault reads the repos itself and refuses a list from the runtime (contract v9)
    log.info(
      `[git-scope] allowed session=${session.sessionId} profile=${request.profile} claim=${request.namespace}/${request.claimName} template=${request.template} exp=${request.endTime} repos=${decision.repos.length}`,
    );
    res.json({ allowed: true });
  } catch (err) {
    log.error(`[git-scope] failed session=${session.sessionId} profile=${request.profile}: ${errMsg(err)}`);
    res.status(500).json({ success: false, error: "git-scope check failed" });
  }
});

export { router as gitScopeRouter };
