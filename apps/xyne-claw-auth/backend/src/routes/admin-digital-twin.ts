import { Prisma } from "@prisma/client";
import { writeAuditLog } from "../lib/audit.js";
import { errMsg } from "../lib/errors.js";
import { HttpError, pausedFor } from "../lib/http.js";
import { LIST_CONCURRENCY, listOf, listTarget, requireAdminPasskey } from "../lib/admin-passkey.js";
import { mapWithConcurrency } from "../lib/concurrency.js";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db.js";
import { requireOrgAdmin, getRequesterId, getOrgId } from "../middleware/agent-acl.js";
import { resolveCanonicalUserIdOrSelf } from "../lib/users-jit.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import * as org from "../acl/policies/org.js";
import * as twin from "../acl/policies/digital-twin.js";
import {
  AdminDigitalTwinControlError,
  adminDisableDigitalTwin,
  adminEnableDigitalTwin,
  adminStartDigitalTwinBackfill,
  parseAdminBackfillWindow,
  summarizeAdminBackfill,
  type AdminBackfillWindowInput,
} from "../services/adminDigitalTwinControl.js";

const log = createLogger("admin-digital-twin");
const router = Router();

// Defense in depth: main.ts also mounts this router behind verified session
// auth and the access-token barrier. Keeping the role guard here ensures the
// router remains admin-only if it is ever mounted elsewhere or tested directly.
router.use(requireOrgAdmin);

/** The target user, only if they are in the admin's own org (admins are per org). */
async function userInOrg(req: Request<{ userId: string }>): Promise<string> {
  const userId = await resolveCanonicalUserIdOrSelf(req.params.userId);
  const orgId = getOrgId(req);
  const user = orgId ? await prisma.user.findFirst({ where: { id: userId, orgId }, select: { id: true } }) : null;
  if (!user) throw new AdminDigitalTwinControlError("User not found", 404, "USER_NOT_FOUND");
  return user.id;
}

function parseLimit(raw: unknown): number {
  const value = Number(raw ?? 25);
  return [10, 25, 50, 100].includes(value) ? value : 25;
}

function sendControlError(res: Response, error: unknown): void {
  if (error instanceof AdminDigitalTwinControlError) {
    res.status(error.status).json({ success: false, error: error.message, code: error.code });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ success: false, error: error.message, ...error.extra });
    return;
  }
  log.error("Admin Digital Twin control failed", {
    error: errMsg(error),
  });
  res.status(500).json({ success: false, error: "Internal server error" });
}

/** One audit row for an admin's change to a person's twin. */
async function audit(req: Request, targetId: string, action: "enable" | "disable" | "backfill", backfill?: AdminBackfillWindowInput | null): Promise<void> {
  const actorUserId = getRequesterId(req);
  await writeAuditLog({
    ...(actorUserId ? { actorUserId } : {}),
    eventType: "AGENT_CONFIG_UPDATED",
    targetId,
    description: `Org admin action on the Digital Twin of ${targetId}: ${action}`,
    metadata: { kind: "digitalTwin", action, ...(backfill ? { from: new Date(backfill.from).toISOString(), to: backfill.to ? new Date(backfill.to).toISOString() : null } : {}) },
  });
}

function parseBackfill(raw: unknown, required: boolean): AdminBackfillWindowInput | null | undefined {
  if (raw == null) {
    if (required) throw new AdminDigitalTwinControlError("backfill is required", 400, "INVALID_BACKFILL_WINDOW");
    return raw as null | undefined;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new AdminDigitalTwinControlError("backfill must be an object or null", 400, "INVALID_BACKFILL_WINDOW");
  }
  const value = raw as Record<string, unknown>;
  if (typeof value["from"] !== "string" || (value["to"] != null && typeof value["to"] !== "string")) {
    throw new AdminDigitalTwinControlError("backfill requires string from/to dates", 400, "INVALID_BACKFILL_WINDOW");
  }
  return { from: value["from"], ...(typeof value["to"] === "string" ? { to: value["to"] } : {}) };
}

/** What the passkey approves: the person and, with a backfill, its window. */
const twinTarget = (userId: string, backfill: AdminBackfillWindowInput | null | undefined): string =>
  backfill ? `${userId} ${backfill.from} ${backfill.to ?? "now"}` : userId;

router.get("/users", guard({ who: ["user"], check: org.admin }), async (req: Request, res: Response) => {
  try {
    const limit = parseLimit(req.query["limit"]);
    const offset = Math.min(1_000_000, Math.max(0, Math.floor(Number(req.query["offset"] ?? 0) || 0)));
    const search = String(req.query["search"] ?? "").trim().slice(0, 200);
    const status = String(req.query["status"] ?? "all");
    // The admin's own org only.
    const orgId = getOrgId(req) ?? "";
    if (!orgId) {
      res.status(400).json({ success: false, error: "No org context" });
      return;
    }
    const sort = String(req.query["sort"] ?? "name_asc");
    if (!["all", "enabled", "disabled"].includes(status)) {
      res.status(400).json({ success: false, error: "status must be all, enabled, or disabled" });
      return;
    }

    const baseWhere: Prisma.UserWhereInput = {
      orgId,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              { id: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const where: Prisma.UserWhereInput = {
      ...baseWhere,
      ...(status === "all" ? {} : { digitalTwinEnabled: status === "enabled" }),
    };
    const orderBy: Prisma.UserOrderByWithRelationInput[] =
      sort === "name_desc"
        ? [{ name: "desc" }, { id: "asc" }]
        : sort === "email_asc"
          ? [{ email: "asc" }, { id: "asc" }]
          : sort === "recently_enabled"
            ? [{ digitalTwinEnabledAt: { sort: "desc", nulls: "last" } }, { name: "asc" }]
            : [{ name: "asc" }, { id: "asc" }];

    const [rows, total, enabled, disabled, organizations] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy,
        skip: offset,
        take: limit,
        select: {
          id: true,
          name: true,
          email: true,
          orgId: true,
          digitalTwinEnabled: true,
          digitalTwinEnabledAt: true,
          digitalTwinBackfillState: true,
          org: { select: { name: true } },
        },
      }),
      prisma.user.count({ where }),
      prisma.user.count({ where: { ...baseWhere, digitalTwinEnabled: true } }),
      prisma.user.count({ where: { ...baseWhere, digitalTwinEnabled: false } }),
      prisma.organization.findMany({
        where: { id: orgId },
        orderBy: { name: "asc" },
        select: { id: true, name: true },
      }),
    ]);

    res.json({
      success: true,
      data: {
        rows: rows.map((row) => ({
          id: row.id,
          name: row.name,
          email: row.email,
          orgId: row.orgId,
          orgName: row.org.name,
          enabled: row.digitalTwinEnabled,
          enabledAt: row.digitalTwinEnabledAt,
          backfill: summarizeAdminBackfill(row.digitalTwinBackfillState),
        })),
        total,
        limit,
        offset,
        summary: { enabled, disabled, total: enabled + disabled },
        organizations,
      },
    });
  } catch (error) {
    sendControlError(res, error);
  }
});

router.post("/users/:userId/enable", guard({ who: ["user"], params: { userId: twin.orgUser }, check: org.admin }), pausedFor("memory-curation-paused", (req) => !!(req.body as { backfill?: unknown } | undefined)?.backfill), async (req: Request<{ userId: string }>, res: Response) => {
  try {
    // The URL parameter may be a canonical Claw id OR a Spaces alias —
    // normalize when resolvable; the service layer rejects unknown ids.
    const userId = await userInOrg(req);
    const backfill = parseBackfill((req.body as { backfill?: unknown } | undefined)?.backfill, false);
    await requireAdminPasskey(req, "digital-twin-enable", twinTarget(userId, backfill));
    const result = await adminEnableDigitalTwin({
      userId,
      ...(backfill !== undefined ? { backfill } : {}),
      onSaved: () => audit(req, userId, "enable", backfill),
    });
    log.info("Org admin enabled Digital Twin for user", {
      actorUserId: getRequesterId(req),
      targetUserId: userId,
      backfillStarted: result.backfillJobIds.length > 0,
    });
    res.json({ success: true, data: { enabled: true, ...result } });
  } catch (error) {
    sendControlError(res, error);
  }
});

router.post("/users/:userId/disable", guard({ who: ["user"], params: { userId: twin.orgUser }, check: org.admin }), async (req: Request<{ userId: string }>, res: Response) => {
  try {
    const userId = await userInOrg(req);
    await requireAdminPasskey(req, "digital-twin-disable", userId);
    const result = await adminDisableDigitalTwin(userId);
    await audit(req, userId, "disable");
    log.info("Org admin disabled Digital Twin for user", {
      actorUserId: getRequesterId(req),
      targetUserId: userId,
      cancelledJobs: result.cancelledJobs,
    });
    res.json({ success: true, data: { disabled: true, ...result } });
  } catch (error) {
    sendControlError(res, error);
  }
});

router.post("/users/:userId/backfill", guard({ who: ["user"], params: { userId: twin.orgUser }, check: org.admin }), pausedFor("memory-curation-paused"), async (req: Request<{ userId: string }>, res: Response) => {
  try {
    const userId = await userInOrg(req);
    const backfill = parseBackfill((req.body as { backfill?: unknown } | undefined)?.backfill, true)!;
    await requireAdminPasskey(req, "digital-twin-backfill", twinTarget(userId, backfill));
    const result = await adminStartDigitalTwinBackfill({ userId, backfill, onSaved: () => audit(req, userId, "backfill", backfill) });
    log.info("Org admin started Digital Twin backfill for user", {
      actorUserId: getRequesterId(req),
      targetUserId: userId,
      from: backfill.from,
      to: backfill.to,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    sendControlError(res, error);
  }
});

const LIST_CHANGES = ["enable", "disable", "backfill"] as const;

/**
 * The same change for several people, with one approval. Body: { change, userIds, backfill? }.
 * Nothing is changed unless all are in the org and may be changed so; then each is changed on their
 * own, and the answer says for whom it worked.
 */
router.post("/users/list", guard({ who: ["user"], check: org.admin }), pausedFor("memory-curation-paused", (req) => !!(req.body as { backfill?: unknown } | undefined)?.backfill), async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as { change?: unknown; backfill?: unknown };
    const change = LIST_CHANGES.find((c) => c === body.change);
    if (!change) throw new AdminDigitalTwinControlError("change must be enable, disable or backfill", 400, "INVALID_CHANGE");
    const userIds = listOf(body, "userIds");
    const backfill = change === "disable" ? null : parseBackfill(body.backfill, change === "backfill");
    if (backfill) parseAdminBackfillWindow(backfill);

    const orgId = getOrgId(req) ?? "";
    const users = orgId ? await prisma.user.findMany({ where: { id: { in: userIds }, orgId }, select: { id: true, name: true, digitalTwinEnabled: true } }) : [];
    if (users.length !== userIds.length) throw new AdminDigitalTwinControlError("Nothing was changed: someone on the list isn't in your organization. Reload the page.", 404, "USER_NOT_FOUND");
    const off = change === "backfill" ? users.filter((u) => !u.digitalTwinEnabled) : [];
    if (off.length > 0) {
      throw new AdminDigitalTwinControlError(`Nothing was changed: turn on the Digital Twin of ${off.map((u) => u.name).join(", ")} first.`, 409, "DIGITAL_TWIN_DISABLED");
    }
    await requireAdminPasskey(req, `digital-twin-${change}-list`, twinTarget(listTarget(userIds), backfill));

    const actorUserId = getRequesterId(req);
    const results = await mapWithConcurrency(userIds, LIST_CONCURRENCY, async (userId) => {
      // On already, and nothing else asked for.
      if (change === "enable" && !backfill && users.some((u) => u.id === userId && u.digitalTwinEnabled)) return { id: userId, ok: true };
      try {
        const onSaved = () => audit(req, userId, change, backfill);
        if (change === "enable") await adminEnableDigitalTwin({ userId, backfill: backfill ?? null, onSaved });
        else if (change === "backfill") await adminStartDigitalTwinBackfill({ userId, backfill: backfill!, onSaved });
        else {
          await adminDisableDigitalTwin(userId);
          await onSaved();
        }
      } catch (error) {
        log.error("Admin Digital Twin control failed", { targetUserId: userId, error: errMsg(error) });
        return { id: userId, ok: false, error: error instanceof AdminDigitalTwinControlError ? error.message : "Something went wrong. Try again." };
      }
      return { id: userId, ok: true };
    });
    log.info("Org admin changed Digital Twins", { actorUserId, change, people: results.length, failed: results.filter((r) => !r.ok).length });
    res.json({ success: true, data: { results } });
  } catch (error) {
    sendControlError(res, error);
  }
});

export { router as adminDigitalTwinRouter };
