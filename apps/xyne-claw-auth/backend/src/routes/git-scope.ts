/**
 *
 * Human explanation of this file :
 *
 * POST /claw/api/v1/sessions/:sessionId/git-scope
 *   the runtime calls it just before creating a sandbox for a profile, and puts the returned
 *   token on the sandbox's claim. git-gateway later checks that token.
 *
 * Who may call : only the runtime, with its signed service proof (requireRuntime) and the run's
 * session token (requireSessionToken), the same guard as the SDLC credentials route.
 *
 * Request  { profile, claimName, namespace, template, endTime }
 * Response { token, mayPush, reason? }, or an error: 400 bad input, 404 profile not allowed for this run, 503 key not set
 *
 * POST /claw/api/v1/sessions/:sessionId/git-scope/may-push {} -> { mayPush, reason? }
 *   the runtime calls it before it uses a sandbox that already exists. Same callers.
 */
import { Router, type Request, type Response } from "express";
import { errMsg } from "../lib/errors.js";
import {
  decideGitScope,
  gitScopeSigningKey,
  parseGitScopeRequest,
  resolveGitScopeBranchKey,
  resolveGitScopeRunScope,
} from "../lib/git-scope-signing.js";
import { sessionMayPush } from "../lib/data-plane.js";
import { effectiveRepoConfigsFromRows, templateDiskRecordFromRows } from "../lib/sandbox-repo-configs.js";
import { sandboxRepoConfigRepository } from "../repositories/index.js";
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
 * body { profile, claimName, namespace, template, endTime }  →  200 { token, mayPush, reason? }
 * 400 bad input · 404 unknown, disabled, or another workspace's or org's profile · 503 not configured.
 * One log line per decision; never the token.
 */
router.post("/:sessionId/git-scope", guard({ who: ["run"] }), async (req: Request, res: Response) => {
  const session = req.session!;
  // every refusal is logged with its reason; the token is never logged
  const refuse = (status: number, error: string, profile?: string) => {
    log.warn(`[git-scope] refused status=${status} session=${session.sessionId} profile=${profile ?? "-"} reason=${error}`);
    res.status(status).json({ success: false, error });
  };

  // no signing key configured: answer 503
  const key = gitScopeSigningKey();
  if (!key) {
    refuse(503, "git-scope signing is not configured (CLAW_GIT_SCOPE_PRIVATE_KEY, CLAW_GIT_SCOPE_KEY_ID)");
    return;
  }
  // check the body
  const now = Math.floor(Date.now() / 1000);
  const parsed = parseGitScopeRequest(req.body, now);
  if (!parsed.ok) {
    refuse(400, parsed.error);
    return;
  }
  const { request } = parsed;
  try {
    // the run's org and workspace, then the profiles it may use, then decide and sign
    const run = await resolveGitScopeRunScope(session);
    // one read of the org's stored rows for both: the run's profiles, and what each template's disk holds
    const rows = run.orgId ? await sandboxRepoConfigRepository.list(run.orgId) : [];
    const configs = effectiveRepoConfigsFromRows(run.orgId, rows, run.workspaceId);
    const branchKey = await resolveGitScopeBranchKey(session);
    const push = await sessionMayPush(session.sessionId);
    const decision = decideGitScope({ request, run, configs, key, now, diskRecord: templateDiskRecordFromRows(run.orgId, rows), branchKey, mayPush: push.mayPush });
    if (!decision.ok) {
      refuse(decision.status, decision.error, request.profile);
      return;
    }
    log.info(
      `[git-scope] signed session=${session.sessionId} profile=${request.profile} claim=${request.namespace}/${request.claimName} template=${request.template} exp=${request.endTime} repos=${decision.repoCount} mayPush=${push.mayPush} kid=${key.kid}`,
    );
    // reply with the signed list, and whether the run may push
    res.json({ token: decision.token, ...push });
  } catch (err) {
    log.error(`[git-scope] failed session=${session.sessionId} profile=${request.profile}: ${errMsg(err)}`);
    res.status(500).json({ success: false, error: "git-scope signing failed" });
  }
});

/**
 * POST /claw/api/v1/sessions/:sessionId/git-scope/may-push  →  200 { mayPush, reason? }
 * The run may push from a sandbox: true only when the data plane says so.
 */
router.post("/:sessionId/git-scope/may-push", guard({ who: ["run"] }), async (req: Request, res: Response) => {
  res.json(await sessionMayPush(req.session!.sessionId));
});

export { router as gitScopeRouter };
