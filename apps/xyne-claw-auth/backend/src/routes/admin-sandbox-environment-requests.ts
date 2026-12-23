/**
 * Sandbox environment requests (org admins only; mounted behind requireAuth + requireOrgAdmin). Everything here is the
 * session's org's: its requests, profiles and git tokens. Another org's are as if they weren't there (404).
 *
 * An org admin fills in the form → a pending request (claw-auth's table is a queue of waiting requests only). Another
 * admin of the org approves it → claw-auth generates the deploy files, and the data plane approves the environment: the
 * vault keeps its whole record (signed settings, profile, files) and claw-auth's row is deleted. A rejection deletes
 * the row too. Approved environments, their files included, are read back from the data plane. Nothing here
 * applies a file to a cluster: a person downloads the files and applies them by hand. Nothing changes the files of
 * an approved environment: a change that needs new files is a new environment under a new name.
 *
 * A change of an existing profile that needs no new files (its name, description, timeouts, boot steps, an added
 * repository) is a request too: GET /profiles/:key gives the profile to start from, POST
 * /profiles/:key/edits sends the change, and it is approved as below, with a passkey for sandbox-profile-edit on
 * `<id>:<sha256 of the edit>`. It is the only way a profile's config changes.
 *
 * What a person asks for is signed by their own browser (xyne-claw-shared sandbox-env/asks.ts), for the request's id that
 * POST /orgs gives. claw-auth hands the signature on, and the data plane takes an approval only of exactly that, with that
 * person as the one who asked. So claw-auth can't change a request, nor name somebody else as the one who asked.
 *
 * Approving has two steps. The first (POST /:id/approval) gives the admin's browser exactly what the approval would
 * send the data plane; the browser hashes it into the passkey's target. The second (POST /:id/approve) carries the
 * passkey's proof and nothing else that is read: the approval is made from the saved request again.
 *
 * No self-approval: the admin who asked for an environment can't approve it (403, nothing written or deleted);
 * another admin of the org must. They may still reject it, which withdraws it. Each request says whether the viewer asked
 * for it (requestedByYou), so the page offers them no Approve.
 *
 * Approving, rejecting (or withdrawing), and downloading the approved files, each need the admin's passkey: a stolen
 * session alone can do none of them. claw-auth checks none itself. It hands the proof on in the data plane call that
 * does the work, and the data plane checks it there: for approving, sandbox-env-approve on `<id>:<sha256 of the
 * approval>`; for rejecting, sandbox-env-reject on `<id>`; for downloading, sandbox-env-download on `<id>`.
 *
 * So does every read of the org's list of git tokens (which git orgs have one, names only): sandbox-org-tokens-list on
 * the session's Claw org, in its own header (x-claw-org-tokens-passkey), each time, and used once. Every route that needs
 * the list reads it once at most, and only for a git org to look up: GET /org-tokens, POST /orgs with a repository of a git
 * org, a request or change sent with one (POST /, POST /profiles/:key/edits), POST /org-tokens/replace, and an
 * approval (POST /:id/approve). An approval's first step (POST /:id/approval) reads none: the approval checks every org
 * again before anything is written. GET /:id reads it only when the header came; without it, each git org is "unknown".
 *
 * Git org tokens. The git gateway fetches with one token per Claw org and GitHub owner or Bitbucket project. A request
 * with a repository of a git org the Claw org has none for must bring one, also when another Claw org has one; POST /orgs says which, and gives the id of the request it is for.
 * The browser encrypts it for the gateway, with a key that comes with the dashboard and never from here, so claw-auth
 * hands on a box it can't open. The box names the Claw org and the person who typed it: it is worth nothing for another. An org's token is replaced by a request of its own (POST /org-tokens/replace),
 * approved by the same rules: another admin of the org, with their passkey (sandbox-org-token-replace on
 * `<id>:<org>:<hash of its box>`). "Copy for gateway" (POST /org-tokens/copy) gives one org's token as the gateway's
 * file, in the box only the gateway can open, for an admin's passkey (sandbox-org-token-copy on `<org>`); it is never
 * part of an environment's files.
 *
 * A request takes no keys in the clear: its body is what is asked for, its id, its signature and the closed boxes, and the settings refuse a
 * `credentials` field.
 */
import { Router, type Request, type Response } from "express";
import { HttpError, asyncHandler, badRequest, ok } from "../lib/http.js";
import { adminPasskeyActor, orgTokensPasskeyOf } from "../lib/admin-passkey.js";
import { copySandboxOrgToken, type SandboxActor } from "../lib/data-plane.js";
import { requireRequester, requireSessionOrg } from "../middleware/agent-acl.js";
import { writeAuditLog } from "../lib/audit.js";
import { createLogger } from "../logger.js";
import { onDataPlane } from "../lib/sandbox-environment/data-plane-refusal.js";
import { loadSandboxEnvironmentPlatform } from "../lib/sandbox-environment/platform.js";
import {
  approveRequest,
  downloadFiles,
  editBody,
  listRequests,
  orgChoices,
  orgTokenList,
  prepareApproval,
  profileToEdit,
  rejectRequest,
  replacementBody,
  requestBody,
  requestDetail,
  requestStoreOf,
  submitEdit,
  submitReplacement,
  submitRequest,
} from "../lib/sandbox-environment/requests.js";
import { tarArchive } from "../lib/sandbox-environment/tar.js";
import { isGatewayOrg } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { guard } from "../acl/guard.js";
import { admin } from "../acl/policies/org.js";

const log = createLogger("sandbox-environment-requests");

export const adminSandboxEnvironmentRequestsRouter = Router();

const STATUSES = new Set(["pending", "approved", "rejected"]);

/** The signed-in admin as the data plane names them: who types a token, and who sends it. */
const actorOf = (req: Request): SandboxActor => ({ org: requireSessionOrg(req), user: requireRequester(req) });

/**
 * The requests, profiles and git tokens of the session's own org: what every route here works on, and nothing else. The
 * data plane's list of the org's git tokens is read for the signed-in admin, who must be on its list of the org's admins,
 * with their passkey for reading it, which the request carries in its own header; without that it is never read.
 */
const storeOf = (req: Request) => requestStoreOf(actorOf(req), orgTokensPasskeyOf(req));

/** The same admin with their passkey approval; the proof is the session's, so its org is the store's. */
async function approverOf(req: Request): ReturnType<typeof adminPasskeyActor> {
  const who = await adminPasskeyActor(req);
  if (who.actor.org !== requireSessionOrg(req)) throw new HttpError(403, "not the session's organization");
  return who;
}

// ── GET /options — what the form offers, and whether files can be generated here ──
adminSandboxEnvironmentRequestsRouter.get(
  "/options",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (_req: Request, res: Response) => {
    const platform = await loadSandboxEnvironmentPlatform();
    ok(res, {
      lists: platform.lists,
      listProblems: platform.listProblems,
      canGenerate: platform.cluster !== null,
      clusterProblems: platform.clusterProblems,
    });
  }),
);

// ── POST /orgs — { repos, forEdit? } → the git orgs of these addresses and which have a token; an id for a request ──
// Nothing is written. The form asks it when its person checks the repositories (with the passkey for the org's list of
// git tokens, when there is a git org), and for an empty list only for the id and the Claw org (no passkey). For a new
// environment it also says which addresses its builder leaves off the disk (GitHub is asked, with no login).
adminSandboxEnvironmentRequestsRouter.post(
  "/orgs",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request, res: Response) => {
    requireRequester(req);
    const { repos, forEdit } = (req.body ?? {}) as { repos?: unknown; forEdit?: unknown };
    if (forEdit !== undefined && typeof forEdit !== "boolean") throw badRequest("forEdit must be a boolean");
    if (!Array.isArray(repos) || repos.length > 20 || !repos.every((repo): repo is string => typeof repo === "string" && repo.length <= 512)) throw badRequest("repos must be a list of at most 20 addresses");
    const choices = await orgChoices(storeOf(req), await loadSandboxEnvironmentPlatform(), repos, forEdit === true);
    res.setHeader("Cache-Control", "no-store");
    ok(res, choices);
  }),
);

// ── GET /org-tokens — which git orgs have a token: version, who asked and who approved. Never a token. With the passkey for the list ──
// Never kept by a cache: it was read with the admin's passkey.
adminSandboxEnvironmentRequestsRouter.get(
  "/org-tokens",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request, res: Response) => {
    requireRequester(req);
    const list = await orgTokenList(storeOf(req), await loadSandboxEnvironmentPlatform());
    res.setHeader("Cache-Control", "no-store");
    ok(res, list);
  }),
);

// ── POST /org-tokens/replace — { org, requestId, box, deviceSignature }: a request for a new token, waiting for another admin ──
adminSandboxEnvironmentRequestsRouter.post(
  "/org-tokens/replace",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = requireRequester(req);
    const { requestId, ...token } = replacementBody(req.body);
    const { org } = token;
    const request = await submitReplacement(storeOf(req), await loadSandboxEnvironmentPlatform(), userId, { actor: actorOf(req), requestId, ...token });
    log.info(`[org-token] user=${userId} org=${org} new token → pending id=${request.id}`);
    void writeAuditLog({
      actorUserId: userId,
      eventType: "SANDBOX_ENVIRONMENT_REQUESTED",
      targetId: `sandbox-environment-request:${request.id}`,
      description: `New git token for "${org}" requested`,
      metadata: { kind: "sandboxOrgToken", requestId: request.id, org },
    });
    ok(res, request);
  }),
);

// ── POST /org-tokens/copy — { org }: "copy for gateway", one org's token as the git gateway's file ──
adminSandboxEnvironmentRequestsRouter.post(
  "/org-tokens/copy",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = requireRequester(req);
    const org = (req.body as { org?: unknown } | undefined)?.org;
    if (!isGatewayOrg(org)) throw badRequest("org must be <host>/<org>");
    // the data plane checks the passkey (sandbox-org-token-copy, on this org), in the call that gives the file
    const who = await approverOf(req);
    const { file, content, version } = await onDataPlane("copy for gateway", () => copySandboxOrgToken({ ...who, org }));
    log.info(`[org-token] admin=${userId} org=${org} version=${version} copied for the gateway`);
    void writeAuditLog({
      actorUserId: userId,
      eventType: "SANDBOX_ORG_TOKEN_COPIED",
      targetId: `sandbox-org-token:${org}`,
      description: `Git token of "${org}" copied for the git gateway`,
      metadata: { kind: "sandboxOrgToken", org, version },
    });
    res.setHeader("Cache-Control", "no-store");
    ok(res, { org, file, content, version });
  }),
);

// ── GET /profiles/:key — an existing profile to change; 409 for one that can't be changed here, and why ──
adminSandboxEnvironmentRequestsRouter.get(
  "/profiles/:key",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ key: string }>, res: Response) => {
    requireRequester(req);
    res.setHeader("Cache-Control", "no-store");
    ok(res, await profileToEdit(storeOf(req), req.params.key));
  }),
);

// ── POST /profiles/:key/edits — { baseHash, changes, requestId, ask, orgTokens? }: a change, waiting for another admin ──
adminSandboxEnvironmentRequestsRouter.post(
  "/profiles/:key/edits",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ key: string }>, res: Response) => {
    const userId = requireRequester(req);
    const { baseHash, changes, requestId, ask, orgTokens } = editBody(req.body);
    const request = await submitEdit(storeOf(req), await loadSandboxEnvironmentPlatform(), userId, req.params.key, { baseHash, changes }, { actor: actorOf(req), requestId, ask, tokens: orgTokens });
    log.info(`[edit] user=${userId} profile=${request.name} fields=${Object.keys(changes).join(",")} → pending id=${request.id}`);
    void writeAuditLog({
      actorUserId: userId,
      eventType: "SANDBOX_ENVIRONMENT_REQUESTED",
      targetId: `sandbox-environment-request:${request.id}`,
      description: `Change of sandbox profile "${request.name}" requested`,
      metadata: { kind: "sandboxProfileEdit", requestId: request.id, name: request.name, fields: Object.keys(changes), orgTokens: request.orgTokens },
    });
    ok(res, request);
  }),
);

// ── POST / — submit a request (does NOT write the live table) ──
adminSandboxEnvironmentRequestsRouter.post(
  "/",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = requireRequester(req);
    // the form, who signed it, and git org tokens in their boxes only: anything else (a key in the clear) is refused by name
    const { fields, requestId, ask, orgTokens } = requestBody(req.body);
    const request = await submitRequest(storeOf(req), await loadSandboxEnvironmentPlatform(), userId, fields, { actor: actorOf(req), requestId, ask, tokens: orgTokens });
    log.info(`[request] user=${userId} environment=${request.name} → pending id=${request.id} orgTokens=${Object.keys(request.orgTokens).join(",") || "-"}`);
    void writeAuditLog({
      actorUserId: userId,
      eventType: "SANDBOX_ENVIRONMENT_REQUESTED",
      targetId: `sandbox-environment-request:${request.id}`,
      description: `Sandbox environment "${request.name}" requested`,
      metadata: { kind: "sandboxEnvironmentRequest", requestId: request.id, name: request.name, workspaceId: request.workspaceId, orgTokens: request.orgTokens },
    });
    ok(res, request);
  }),
);

// ── GET / — every request, newest first; ?status=pending|approved|rejected ──
adminSandboxEnvironmentRequestsRouter.get(
  "/",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request, res: Response) => {
    const viewerId = requireRequester(req);
    const status = typeof req.query["status"] === "string" && STATUSES.has(req.query["status"]) ? req.query["status"] : undefined;
    // each request says whether the viewer asked for it (requestedByYou): the page then offers them no Approve
    ok(res, await listRequests(storeOf(req), viewerId, status));
  }),
);

// ── GET /:id — one request: who asked, the settings, and for a pending one the files it would give ──
// Never kept by a cache: with the passkey for the list, it says which git orgs have a token.
adminSandboxEnvironmentRequestsRouter.get(
  "/:id",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const viewerId = requireRequester(req);
    const detail = await requestDetail(storeOf(req), await loadSandboxEnvironmentPlatform(), req.params.id, viewerId);
    res.setHeader("Cache-Control", "no-store");
    ok(res, detail);
  }),
);

// ── POST /:id/approval — the approval's first step: what it would send the data plane, for the passkey's target ──
// Never for the admin who asked for it (403). Nothing is written, unless the vault already has what was asked (an
// approval cut short): then the request leaves the queue and the answer is { approved }. Never kept by a cache. It
// reads no list of git tokens, so it takes no passkey for one.
adminSandboxEnvironmentRequestsRouter.post(
  "/:id/approval",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const reviewerId = requireRequester(req);
    const prepared = await prepareApproval(storeOf(req), await loadSandboxEnvironmentPlatform(), reviewerId, req.params.id);
    res.setHeader("Cache-Control", "no-store");
    ok(res, prepared);
  }),
);

// ── POST /:id/approve — nothing of the body is read ──
// Never by the admin who asked for it (403, nothing changes). A request that only replaces an org's token has no first
// step: its passkey is for sandbox-org-token-replace, on this request, org and the hash of the token's box. An approval
// with a git org also carries the passkey for the org's list of git tokens: it checks every org's token again here.
adminSandboxEnvironmentRequestsRouter.post(
  "/:id/approve",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const reviewerId = requireRequester(req);
    // the data plane checks the passkey (for exactly this approval, edit or token), in the call that approves
    const who = await approverOf(req);
    // the audit entry is written in the approval's own transaction (requests.ts approveRequest)
    const request = await approveRequest(storeOf(req), await loadSandboxEnvironmentPlatform(), who, req.params.id);
    log.info(`[approve] admin=${reviewerId} environment=${request.name} id=${request.id} fingerprint=${request.filesFingerprint}`);
    ok(res, request);
  }),
);

// ── POST /:id/reject — { note? }. The admin who asked may reject (withdraw) their own request ──
// The data plane drops what it keeps for it: what was asked for, as signed, and its git org tokens. It checks the
// admin's passkey (sandbox-env-reject, on this request's id) in that call; without one nothing changes.
adminSandboxEnvironmentRequestsRouter.post(
  "/:id/reject",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const reviewerId = requireRequester(req);
    const who = await approverOf(req);
    const body = (req.body ?? {}) as { note?: unknown };
    // the row is deleted and the audit entry (workspace, reason) written in the rejection's own transaction
    const request = await rejectRequest(storeOf(req), await loadSandboxEnvironmentPlatform(), reviewerId, req.params.id, body.note, async () => who);
    log.info(`[reject] admin=${reviewerId} environment=${request.name} id=${request.id}`);
    ok(res, request);
  }),
);

// ── GET /:id/files — the files kept with an approved request, to read: the same download as files.tar ──
adminSandboxEnvironmentRequestsRouter.get(
  "/:id/files",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    requireRequester(req);
    // the data plane checks the passkey (sandbox-env-download, on this request), in the call that gives the files
    const { row, files } = await downloadFiles(storeOf(req), await approverOf(req), req.params.id);
    res.setHeader("Cache-Control", "no-store");
    ok(res, { fingerprint: row.filesFingerprint, files });
  }),
);

// ── GET /:id/files.tar — the same files as one download ──
adminSandboxEnvironmentRequestsRouter.get(
  "/:id/files.tar",
  guard({ who: ["user"], check: admin }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    requireRequester(req);
    // the data plane checks the passkey (sandbox-env-download, on this request), in the call that gives the files
    const { row, files } = await downloadFiles(storeOf(req), await approverOf(req), req.params.id);
    const archive = tarArchive(files, row.reviewedAt ?? row.updatedAt);
    res.setHeader("Content-Type", "application/x-tar");
    res.setHeader("Content-Disposition", `attachment; filename="${row.key}-sandbox-environment.tar"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(archive);
  }),
);
