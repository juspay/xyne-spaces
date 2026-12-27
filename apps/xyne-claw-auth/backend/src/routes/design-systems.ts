/**
 * Org-level design systems.
 *
 * A design system used to be one free-text blob per agent
 * (`agent.config.designSystem`, edited through `PATCH /agents/:slug/design-system`).
 * These routes serve the record form: several per org, each with its own
 * DESIGN.md, token CSS and asset descriptors.
 *
 * Three notes on the ACL, because it is NOT a copy of the agent rule:
 *
 *  - The agent rule is "owner, EDITOR/CONTRIBUTOR share, or agent admin", and it
 *    is scoped by agent slug. A DesignSystem has no slug and no share rows — it
 *    belongs to the org — so the write rule is the org-level analogue:
 *    **creator or agent admin** (rows are always looked up in the caller's org).
 *  - `designMd` and `tokensCss` are stored texts (lib/data-plane.ts, texts): the row holds their
 *    markers, a save sends a sealed box. The data plane has the same rules, and their size limits.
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
import { getOrgId, getRequesterId } from "../middleware/agent-acl.js";
import { DataPlaneError, deleteNamedTexts, storeText, type TextActor } from "../lib/data-plane.js";
import { DeviceSignature } from "../lib/transit.js";
import { ROW_ID, TextInput, textSource } from "./texts.js";
import { writeAuditLog } from "../lib/audit.js";
import { asyncHandler, ok, badRequest, unauthorized, notFound, errMsg } from "../lib/http.js";
import { guard } from "../acl/guard.js";
import * as org from "../acl/policies/org.js";
import * as designSystem from "../acl/policies/design-system.js";
import * as conversation from "../acl/policies/conversation.js";

import { createLogger } from "../logger.js";
const log = createLogger("design-systems");

export const designSystemsRouter: Router = Router();

const MAX_NAME_CHARS = 120;
/** Each text field's kind, and what a person reads when it is too long (the data plane's MAX_UNITS). */
const TEXTS = {
  designMd: { kind: "design-system", tooLong: "designMd must be at most 32,000 characters" },
  tokensCss: { kind: "design-tokens", tooLong: "tokensCss must be at most 64,000 characters" },
} as const;
type TextField = keyof typeof TEXTS;

const assetsSchema = z.record(z.string(), z.unknown());

const createSchema = z.object({
  name: z.string().trim().min(1).max(MAX_NAME_CHARS),
  /** The id its texts were sealed to (texts/intake with create). */
  id: z.string().regex(ROW_ID).optional(),
  designMd: TextInput.optional(),
  tokensCss: TextInput.optional(),
  assets: assetsSchema.nullable().optional(),
  source: z.enum(DESIGN_SYSTEM_SOURCES).optional(),
  sourceUrl: z.string().url().max(2048).nullable().optional(),
  sourceRepo: z.string().max(512).nullable().optional(),
  sourceCommit: z.string().max(128).nullable().optional(),
});

const updateSchema = createSchema.omit({ id: true }).partial().extend({
  /** The editor's signature over the texts this save clears (op text-delete). */
  deleteSignature: DeviceSignature.optional(),
});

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


/** Store the texts `input` sends for system `id`; the columns they go to, with their markers. */
async function storeTexts(req: Request, actor: TextActor, id: string, input: Partial<Record<TextField, TextInput | undefined>>): Promise<Partial<Record<TextField, string>>> {
  // Each source is checked before the first put.
  const sent = (Object.keys(TEXTS) as TextField[]).flatMap((field) => {
    const value = input[field];
    return value === undefined ? [] : [{ field, from: value === "" ? undefined : textSource(req, value) }];
  });
  const out: Partial<Record<TextField, string>> = {};
  for (const { field, from } of sent) {
    try {
      out[field] = from ? (await storeText(actor, TEXTS[field].kind, { orgId: actor.orgId, designSystemId: id }, from.source, { base: from.base })).marker : "";
    } catch (err) {
      if (err instanceof DataPlaneError && err.status === 413) throw badRequest(TEXTS[field].tooLong, "text-too-long");
      throw err;
    }
  }
  return out;
}

/** Delete the texts `markers` name. The save or delete they go with stands without it. */
const dropTexts = (actor: TextActor, markers: string[], deviceSignature: string | undefined) =>
  deleteNamedTexts(actor, markers, deviceSignature).catch((err: unknown) => log.warn(`[design-systems] texts not deleted: ${errMsg(err)}`));

const toJsonInput = (assets: Record<string, unknown> | null | undefined) =>
  assets === undefined ? undefined : (assets as Prisma.InputJsonValue | null);

designSystemsRouter.get("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const { orgId } = requireCaller(req);
  ok(res, await designSystemRepository.listByOrg(orgId));
}));

designSystemsRouter.post("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const caller = requireCaller(req);
  const input = parseBody(createSchema, req.body);

  const { designMd, tokensCss, ...rest } = input;
  if ((designMd || tokensCss) && !input.id) throw badRequest("id (the intake's rowId) is required with a sealed text");
  let created = await designSystemRepository.create(caller.orgId, caller.requesterId, { ...rest, assets: toJsonInput(input.assets) });
  try {
    const texts = await storeTexts(req, { orgId: caller.orgId, userId: caller.requesterId }, created.id, { designMd, tokensCss });
    created = await designSystemRepository.setTexts(created.id, texts);
  } catch (err) {
    await designSystemRepository.remove(created.id, caller.orgId).catch(() => {});
    throw err;
  }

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

  const { designMd, tokensCss, deleteSignature, ...rest } = input;
  const actor = { orgId: caller.orgId, userId: caller.requesterId };
  const texts = await storeTexts(req, actor, existing.id, { designMd, tokensCss });
  const updated = await designSystemRepository.update(existing.id, caller.orgId, { ...rest, ...texts, assets: toJsonInput(input.assets) }, !!designMd || !!tokensCss);
  if (!updated) throw notFound("Design system not found");
  await dropTexts(actor, (Object.keys(texts) as TextField[]).filter((f) => !texts[f]).map((f) => existing[f]), deleteSignature);

  await writeAuditLog({
    actorUserId: caller.requesterId,
    eventType: "DESIGN_SYSTEM_UPDATED",
    targetId: updated.id,
    description: `Design system "${updated.name}" updated`,
    metadata: { orgId: caller.orgId, changed: [...Object.keys(rest), ...Object.keys(texts)], version: updated.version },
  });

  ok(res, updated);
}));

designSystemsRouter.delete("/:id", guard({ who: ["user"], params: { id: designSystem.edit } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const caller = requireCaller(req);

  const existing = await designSystemRepository.findById(req.params.id, caller.orgId);
  if (!existing) throw notFound("Design system not found");

  // Before the row goes: the data plane takes the signature only from the system's editor.
  const { deleteSignature } = parseBody(z.object({ deleteSignature: DeviceSignature.optional() }), req.body);
  await dropTexts({ orgId: caller.orgId, userId: caller.requesterId }, [existing.designMd, existing.tokensCss], deleteSignature);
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
