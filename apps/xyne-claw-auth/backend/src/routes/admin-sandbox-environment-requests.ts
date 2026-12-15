/**
 * Sandbox environment requests (Claw admins only; mounted behind requireAuth + requireClawAdmin).
 *
 * A Claw admin fills in the form → a pending request. A Claw admin approves it → claw-auth generates
 * the deploy files, keeps them with the request and writes the live profile row. Nothing here applies
 * a file to a cluster: a person downloads the files and applies them by hand.
 *
 * Approve and reject carry only the request's id. The settings are read from the saved request.
 */
import { Router, type Request, type Response } from "express";
import { asyncHandler, ok } from "../lib/http.js";
import { requireRequester } from "../middleware/agent-acl.js";
import { writeAuditLog } from "../lib/audit.js";
import { createLogger } from "../logger.js";
import { gitScopeSigningKey } from "../lib/git-scope-signing.js";
import { loadSandboxEnvironmentPlatform } from "../lib/sandbox-environment/platform.js";
import {
  approveRequest,
  approvedFiles,
  listRequests,
  rejectRequest,
  renewBuildNote,
  requestDetail,
  requestStore,
  submitRequest,
  verifyFiles,
} from "../lib/sandbox-environment/requests.js";
import { tarArchive } from "../lib/sandbox-environment/tar.js";

const log = createLogger("sandbox-environment-requests");

export const adminSandboxEnvironmentRequestsRouter = Router();

const STATUSES = new Set(["pending", "approved", "rejected"]);

// ── GET /options — what the form offers, and whether files can be generated here ──
adminSandboxEnvironmentRequestsRouter.get(
  "/options",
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

// ── POST / — submit a request (does NOT write the live table) ──
adminSandboxEnvironmentRequestsRouter.post(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = requireRequester(req);
    const body = (req.body ?? {}) as { fields?: unknown };
    const request = await submitRequest(requestStore, await loadSandboxEnvironmentPlatform(), userId, body.fields);
    log.info(`[request] user=${userId} environment=${request.name} → pending id=${request.id}`);
    void writeAuditLog({
      actorUserId: userId,
      eventType: "SANDBOX_ENVIRONMENT_REQUESTED",
      targetId: `sandbox-environment-request:${request.id}`,
      description: `Sandbox environment "${request.name}" requested`,
      metadata: { kind: "sandboxEnvironmentRequest", requestId: request.id, name: request.name, workspaceId: request.workspaceId },
    });
    ok(res, request);
  }),
);

// ── GET / — every request, newest first; ?status=pending|approved|rejected ──
adminSandboxEnvironmentRequestsRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const status = typeof req.query["status"] === "string" && STATUSES.has(req.query["status"]) ? req.query["status"] : undefined;
    ok(res, await listRequests(requestStore, status));
  }),
);

// ── GET /:id — one request: who asked, the settings, and for a pending one the files it would give ──
adminSandboxEnvironmentRequestsRouter.get(
  "/:id",
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    ok(res, await requestDetail(requestStore, await loadSandboxEnvironmentPlatform(), req.params.id));
  }),
);

// ── POST /:id/approve — by id only: the body is not read ──
adminSandboxEnvironmentRequestsRouter.post(
  "/:id/approve",
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const reviewerId = requireRequester(req);
    // the builder's build note is signed here, with claw-auth's git-scope key
    const request = await approveRequest(requestStore, await loadSandboxEnvironmentPlatform(), reviewerId, req.params.id, gitScopeSigningKey());
    log.info(`[approve] admin=${reviewerId} environment=${request.name} id=${request.id} fingerprint=${request.filesFingerprint}`);
    void writeAuditLog({
      actorUserId: reviewerId,
      eventType: "SANDBOX_ENVIRONMENT_APPROVED",
      targetId: `sandbox-environment-request:${request.id}`,
      description: `Sandbox environment "${request.name}" approved`,
      metadata: {
        kind: "sandboxEnvironmentRequest",
        requestId: request.id,
        name: request.name,
        workspaceId: request.workspaceId,
        requestedByUserId: request.requestedBy.id,
        filesFingerprint: request.filesFingerprint,
        files: request.files,
      },
    });
    ok(res, request);
  }),
);

// ── POST /:id/renew-build-note — by id only: a new build note for an approved environment's builder ──
// Changes the note in the saved builder file and nothing else; whoever applies the files replaces that one file.
adminSandboxEnvironmentRequestsRouter.post(
  "/:id/renew-build-note",
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const adminId = requireRequester(req);
    const request = await renewBuildNote(requestStore, await loadSandboxEnvironmentPlatform(), req.params.id, gitScopeSigningKey());
    log.info(`[renew-build-note] admin=${adminId} environment=${request.name} id=${request.id} until=${request.buildNoteExpiresAt}`);
    void writeAuditLog({
      actorUserId: adminId,
      eventType: "SANDBOX_ENVIRONMENT_BUILD_NOTE_RENEWED",
      targetId: `sandbox-environment-request:${request.id}`,
      description: `Build note of sandbox environment "${request.name}" renewed`,
      metadata: {
        kind: "sandboxEnvironmentRequest",
        requestId: request.id,
        name: request.name,
        buildNoteExpiresAt: request.buildNoteExpiresAt,
        previousBuildNoteExpiresAt: request.previousBuildNoteExpiresAt,
        files: request.files,
      },
    });
    ok(res, request);
  }),
);

// ── POST /:id/reject — { note? } ──
adminSandboxEnvironmentRequestsRouter.post(
  "/:id/reject",
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const reviewerId = requireRequester(req);
    const body = (req.body ?? {}) as { note?: unknown };
    const request = await rejectRequest(requestStore, reviewerId, req.params.id, body.note);
    log.info(`[reject] admin=${reviewerId} environment=${request.name} id=${request.id}`);
    void writeAuditLog({
      actorUserId: reviewerId,
      eventType: "SANDBOX_ENVIRONMENT_REJECTED",
      targetId: `sandbox-environment-request:${request.id}`,
      description: `Sandbox environment "${request.name}" rejected`,
      metadata: { kind: "sandboxEnvironmentRequest", requestId: request.id, name: request.name, requestedByUserId: request.requestedBy.id },
    });
    ok(res, request);
  }),
);

// ── GET /:id/files — the files kept with an approved request, to read ──
adminSandboxEnvironmentRequestsRouter.get(
  "/:id/files",
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const { row, files } = await approvedFiles(requestStore, req.params.id);
    ok(res, { fingerprint: row.filesFingerprint, files });
  }),
);

// ── POST /:id/verify — are these the files that were approved? { files: [{ path, sha256 }] } ──
// For whoever adds the files to the deploy repo, or reviews that change: a file edited after
// approval, or an extra file put in the folder, shows here. Nothing is written.
adminSandboxEnvironmentRequestsRouter.post(
  "/:id/verify",
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    ok(res, await verifyFiles(requestStore, req.params.id, (req.body as { files?: unknown } | undefined)?.files));
  }),
);

// ── GET /:id/files.tar — the same files as one download ──
adminSandboxEnvironmentRequestsRouter.get(
  "/:id/files.tar",
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const { row, files } = await approvedFiles(requestStore, req.params.id);
    const archive = tarArchive(files, row.reviewedAt ?? row.updatedAt);
    res.setHeader("Content-Type", "application/x-tar");
    res.setHeader("Content-Disposition", `attachment; filename="${row.key}-sandbox-environment.tar"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(archive);
  }),
);
