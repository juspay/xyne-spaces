/**
 * Org-level design systems.
 *
 * A design system used to be one free-text blob per agent
 * (`agent.config.designSystem`, edited through `PATCH /agents/:slug/design-system`).
 * These routes serve the record form: several per org, each with its own
 * DESIGN.md, token CSS and asset descriptors.
 *
 * Two notes on the ACL, because it is NOT a copy of the agent rule:
 *
 *  - The agent rule is "owner, EDITOR/CONTRIBUTOR share, or agent admin", and it
 *    is scoped by agent slug. A DesignSystem has no slug and no share rows — it
 *    belongs to the org — so the write rule is the org-level analogue:
 *    **creator or agent admin** (rows are always looked up in the caller's org).
 *  - Reads are org-wide on purpose. Every agent in the org can be pointed at any
 *    of these, so hiding one from a member who can already select it would only
 *    make the picker lie.
 *
 * Cross-org access returns 404 rather than 403: every lookup is filtered by the
 * caller's orgId, so another org's row is indistinguishable from a missing one.
 */

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import {
  designSystemRepository,
  DESIGN_SYSTEM_SOURCES,
} from "../repositories/index.js";
import { DESIGN_SYSTEM_MAX_CHARS } from "../repositories/designSystemRepository.js";
import { getOrgId, getRequesterId } from "../middleware/agent-acl.js";
import { writeAuditLog } from "../lib/audit.js";
import { asyncHandler, ok, badRequest, unauthorized, notFound } from "../lib/http.js";
import { guard } from "../acl/guard.js";
import { isSelf, principalOf } from "../acl/principal.js";
import { requireAdminPasskey } from "../lib/admin-passkey.js";
import * as org from "../acl/policies/org.js";
import * as designSystem from "../acl/policies/design-system.js";
import * as conversation from "../acl/policies/conversation.js";

import { createLogger } from "../logger.js";
const log = createLogger("design-systems");

export const designSystemsRouter: Router = Router();

const MAX_NAME_CHARS = 120;
/** Token CSS is not prompt-injected, so it is not bound by the 32k prompt cap. */
const MAX_TOKENS_CSS_CHARS = 64_000;

const assetsSchema = z.record(z.string(), z.unknown());

const createSchema = z.object({
  name: z.string().trim().min(1).max(MAX_NAME_CHARS),
  designMd: z.string().max(DESIGN_SYSTEM_MAX_CHARS).optional(),
  tokensCss: z.string().max(MAX_TOKENS_CSS_CHARS).optional(),
  assets: assetsSchema.nullable().optional(),
  source: z.enum(DESIGN_SYSTEM_SOURCES).optional(),
  sourceUrl: z.string().url().max(2048).nullable().optional(),
  sourceRepo: z.string().max(512).nullable().optional(),
  sourceCommit: z.string().max(128).nullable().optional(),
});

const updateSchema = createSchema.partial();

/** 32k is the cap the claw runtime enforces before injecting
 *  (apps/xyne-claw/src/task-commands.ts). Rejecting at write time keeps a saved
 *  system from being silently dropped at run time. */
const describeZodError = (err: z.ZodError): string =>
  err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw badRequest(describeZodError(parsed.error));
  return parsed.data;
}

interface Caller {
  requesterId: string;
  orgId: string;
}

function requireCaller(req: Request): Caller {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("Authenticated user is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("Organization context is required");
  return { requesterId, orgId };
}


const toJsonInput = (assets: Record<string, unknown> | null | undefined) =>
  assets === undefined ? undefined : (assets as Prisma.InputJsonValue | null);

designSystemsRouter.get("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const { orgId } = requireCaller(req);
  ok(res, await designSystemRepository.listByOrg(orgId));
}));

designSystemsRouter.post("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const caller = requireCaller(req);
  const input = parseBody(createSchema, req.body);

  const created = await designSystemRepository.create(caller.orgId, caller.requesterId, {
    ...input,
    assets: toJsonInput(input.assets),
  });

  await writeAuditLog({
    actorUserId: caller.requesterId,
    eventType: "DESIGN_SYSTEM_CREATED",
    targetId: created.id,
    description: `Design system "${created.name}" created`,
    metadata: { orgId: caller.orgId, source: created.source },
  });

  res.status(201);
  ok(res, created);
}));

designSystemsRouter.get("/:id", guard({ who: ["user"], params: { id: designSystem.see } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const { orgId } = requireCaller(req);
  const row = await designSystemRepository.findById(req.params.id, orgId);
  if (!row) throw notFound("Design system not found");
  ok(res, row);
}));

// Creator or agent admin: the org-level analogue of the agent rule (see the header note).
designSystemsRouter.patch("/:id", guard({ who: ["user"], params: { id: designSystem.edit } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const caller = requireCaller(req);
  const input = parseBody(updateSchema, req.body);

  const existing = await designSystemRepository.findById(req.params.id, caller.orgId);
  if (!existing) throw notFound("Design system not found");

  const updated = await designSystemRepository.update(existing.id, caller.orgId, {
    ...input,
    assets: toJsonInput(input.assets),
  });
  if (!updated) throw notFound("Design system not found");

  await writeAuditLog({
    actorUserId: caller.requesterId,
    eventType: "DESIGN_SYSTEM_UPDATED",
    targetId: updated.id,
    description: `Design system "${updated.name}" updated`,
    metadata: { orgId: caller.orgId, changed: Object.keys(input), version: updated.version },
  });

  ok(res, updated);
}));

designSystemsRouter.delete("/:id", guard({ who: ["user"], params: { id: designSystem.edit } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const caller = requireCaller(req);

  const existing = await designSystemRepository.findById(req.params.id, caller.orgId);
  if (!existing) throw notFound("Design system not found");

  if (!isSelf(principalOf(req), existing.createdBy)) await requireAdminPasskey(req, "design-system-delete", existing.id, "agent-admin");
  const removed = await designSystemRepository.remove(existing.id, caller.orgId);
  if (!removed) throw notFound("Design system not found");

  await writeAuditLog({
    actorUserId: caller.requesterId,
    eventType: "DESIGN_SYSTEM_DELETED",
    targetId: existing.id,
    description: `Design system "${existing.name}" deleted`,
    metadata: { orgId: caller.orgId },
  });

  log.info(`[design-systems] deleted id=${existing.id} org=${caller.orgId} by=${caller.requesterId}`);
  ok(res, { id: existing.id });
}));


// The caller's own conversation (acl/policies/conversation.ts write), and a design system of their org.
designSystemsRouter.put(
  "/conversations/:conversationId",
  guard({ who: ["user"], params: { conversationId: conversation.write }, body: { designSystemId: designSystem.see }, required: ["designSystemId"] }),
  asyncHandler(async (req: Request<{ conversationId: string }>, res: Response) => {
    const caller = requireCaller(req);
    const { designSystemId } = parseBody(
      z.object({ designSystemId: z.string().min(1) }),
      req.body,
    );

    const system = await designSystemRepository.findById(designSystemId, caller.orgId);
    if (!system) throw notFound("Design system not found");

    ok(res, await designSystemRepository.pinConversation(
      req.params.conversationId,
      system.id,
      caller.orgId,
      caller.requesterId,
    ));
  }),
);

designSystemsRouter.delete(
  "/conversations/:conversationId",
  guard({ who: ["user"], params: { conversationId: conversation.write } }),
  asyncHandler(async (req: Request<{ conversationId: string }>, res: Response) => {
    const { orgId } = requireCaller(req);
    const removed = await designSystemRepository.unpinConversation(req.params.conversationId, orgId);
    ok(res, { conversationId: req.params.conversationId, unpinned: removed });
  }),
);
