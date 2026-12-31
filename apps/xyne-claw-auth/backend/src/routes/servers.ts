/**
 * The connector catalog: built-in connectors (defined by code, mcp/static-adapters.ts) and each
 * org's custom HTTP connectors (CustomConnector rows, lib/connector-visibility.ts).
 *
 *   GET    /                            the catalog as the requester's org sees it
 *   GET    /credential-fields           credential forms by type, for that org
 *   POST   /                            add a custom HTTP connector, or edit one (owner or org admin)
 *   POST   /:id/request-publish         ask again after a rejection
 *   GET    /publish-requests            org admin: the org's custom connectors awaiting review
 *   POST   /publish-requests/:id/approve|reject   org admin of that connector's org
 *   DELETE /:id                         a custom connector: its owner or an org admin
 *
 * A custom connector is created "pending" and runs for no one until an admin of its org approves
 * it; any edit puts it back to "pending". An edit, a rejection and a delete first take the approved
 * address back at the data plane, and change nothing when that fails. Built-in rows can't be
 * created, edited or deleted here.
 */
import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { asyncHandler, ok, badRequest, unauthorized, forbidden, notFound, conflict, errMsg, HttpError } from "../lib/http.js";
import { prisma } from "../db.js";
import type { CredentialField } from "../mcp/types.js";
import { getCredentialFieldsByServerType } from "../mcp/connector-definitions.js";
import { getOrgId, getRequesterId, isOrgAdmin } from "../middleware/agent-acl.js";
import { writeAuditLog } from "../lib/audit.js";
import { guard } from "../acl/guard.js";
import * as org from "../acl/policies/org.js";
import * as connector from "../acl/policies/connector.js";
import { assertSafeOutboundUrl } from "../lib/safe-fetch.js";
import { isOAuthConnector } from "./oauth-token.js";
import { clearConnectorTools, isBuiltInConnector, isVisibleInOrg } from "../lib/connector-visibility.js";
import { SPACES_SERVERS } from "../lib/spaces-session-server-types.js";
import { requireAdminPasskey } from "../lib/admin-passkey.js";
import { forgetConnectorAddress } from "../lib/data-plane.js";
import { createLogger } from "../logger.js";
import { connectorApprovalTarget } from "xyne-claw-shared/mcp/connector-address";

const log = createLogger("servers");
const router = Router();

/** A definition is a few templates and a form; this leaves plenty of room. */
const MAX_DEFINITION_BYTES = 64 * 1024;
/** Connectors one person may have waiting for review. */
const MAX_PENDING_PER_PERSON = 50;

/** Before a custom connector's row changes: its approved address is taken back, or nothing changes. */
async function takeBackAddress(orgId: string, type: string): Promise<void> {
  await forgetConnectorAddress(orgId, type).catch((err: unknown) => {
    log.warn(`[servers] address of ${type} in org=${orgId} not taken back: ${errMsg(err)}`);
    throw new HttpError(503, "The connector's approval couldn't be taken back, so nothing was changed. Try again in a moment.");
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const MASKED_VALUE = "[redacted]";

function catalogValue(value: unknown): string {
  return typeof value === "string" && /\{\{\s*[\w.:-]+\s*\}\}/.test(value) ? value : MASKED_VALUE;
}

// Keep template braces, repeated parameters and URL encoding intact.
function catalogUrl(url: string): string {
  return url
    .replace(/^(\s*(?:https?:)?\/\/)([^/?#]*)@/i, (_, prefix: string, info: string) =>
      prefix + info.split(/:(?![^{}]*\}\})/).map(catalogValue).join(":") + "@")
    .replace(/\?[^#]*/, (query) => query.replace(/=([^&]*)/g, (_, value: string) => "=" + catalogValue(value)));
}

function catalogTemplate(template: unknown) {
  if (!isRecord(template)) return null;
  const { url, headers, ...rest } = template;
  return {
    ...rest,
    ...(typeof url === "string" ? { url: catalogUrl(url) } : {}),
    ...(isRecord(headers) ? {
      headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, catalogValue(value)])),
    } : {}),
  };
}

/** Header and URL parameter names whose value is a credential. */
const CREDENTIAL_NAME = /((^|[-_])(auth|authorization|cookie|signature)|token|secret|password|(api|access|private|subscription|functions)[-_]?key|^key)$/i;

/** The header or URL parameter whose credential is typed in instead of naming a `{{field}}` of the credential form. */
function typedCredential(url: string, headers: unknown): string | undefined {
  const parameters = [...url.matchAll(/[?&]([^=&#]+)=([^&#]*)/g)].map(([, name, value]) => [name!, value] as const);
  return [...Object.entries(isRecord(headers) ? headers : {}), ...parameters].find(
    ([name, value]) => CREDENTIAL_NAME.test(name) && String(value ?? "").trim() !== "" && !/\{\{[^{}]+\}\}/.test(String(value)),
  )?.[0];
}

/**
 * A custom connector's config: http only. A stdio connector would spawn a process inside the
 * gateway from database text, so stdio connectors exist only as code-reviewed adapters.
 */
function validateConnectorConfig(input: {
  /** The registry row's address, saved beside the template's. */
  url?: string;
  transport: "stdio" | "http";
  launchConfigTemplate?: Prisma.InputJsonValue | undefined;
  httpConfigTemplate?: Prisma.InputJsonValue | undefined;
}): string | null {
  if (input.transport === "stdio" || input.launchConfigTemplate) {
    return "stdio connectors cannot be registered via the API. Add a code-reviewed static adapter, or register an http (remote) MCP connector instead.";
  }
  const http: unknown = input.httpConfigTemplate;
  if (!isRecord(http)) return "http transport requires HTTP Config JSON";
  const url = http["url"];
  if (typeof url !== "string" || url.trim().length === 0) return "HTTP Config JSON must include non-empty url";
  if (!url.includes("{{") && !isAbsoluteHttpUrl(url)) return "HTTP Config JSON url must be an absolute http(s) URL";
  const typed = [url, input.url ?? ""].map((u) => typedCredential(u, http["headers"])).find(Boolean);
  if (typed) return `The value of "${typed}" can't be typed here. On Claw's MCP page, add a credential field for it and write the field's name instead, for example Bearer {{token}}.`;
  return null;
}

/** The first `{{name}}` in the template that isn't a field of the credential form: it would be filled with nothing. */
function missingField(httpConfigTemplate: unknown, credentialForm: unknown): string | undefined {
  const listed = isRecord(credentialForm) ? credentialForm["fields"] : undefined;
  const fields = (Array.isArray(listed) ? listed : []).map((f: unknown) => (isRecord(f) ? f["name"] : undefined));
  const http = isRecord(httpConfigTemplate) ? httpConfigTemplate : {};
  const used = JSON.stringify([http["url"], http["headers"]]).matchAll(/\{\{\s*(?:b64:)?([a-zA-Z0-9_.:-]+)\s*\}\}/g);
  return [...used].map(([, name]) => name!).find((name) => !fields.includes(name));
}

const NOT_APPROVABLE = "The connector's URL must start with a fixed https host, and its URL and headers must be plain ASCII text";

type ServerWithCustom = Prisma.McpServerGetPayload<{ include: { custom: true } }>;

/**
 * A catalog row for the UI. A custom connector's definition and review state come from its
 * CustomConnector row; `connectorMeta` keeps the shape the UI reads (owner, publish status).
 */
function catalogRow(server: ServerWithCustom, canEdit: boolean) {
  const { custom, ...registry } = server;
  return {
    ...registry,
    builtIn: isBuiltInConnector(server.type),
    oauth: isOAuthConnector(server.type, server.isOauth),
    ...(custom
      ? {
          orgId: custom.orgId,
          // The definition's version, sent back when approving it (see /publish-requests/:id/approve).
          definitionUpdatedAt: custom.updatedAt.toISOString(),
          credentialForm: custom.credentialForm,
          url: canEdit ? server.url : catalogUrl(server.url),
          httpConfigTemplate: canEdit ? custom.httpConfigTemplate : catalogTemplate(custom.httpConfigTemplate),
          healthcheckSpec: custom.healthcheckSpec,
          writeToolPolicy: custom.writeToolPolicy,
          connectorMeta: {
            ownerType: "user",
            ownerUserId: custom.ownerUserId,
            // The UI's words: "global" is shared with the whole org (approved), "personal" is
            // the author's and the org admins' only, until approved.
            scope: custom.status === "approved" ? "global" : "personal",
            publishStatus: custom.status,
            // Pending since its last create or edit.
            ...(custom.status === "pending" ? { publishRequestedAt: custom.updatedAt.toISOString() } : {}),
            ...(custom.reviewedAt ? { publishReviewedAt: custom.reviewedAt.toISOString() } : {}),
            ...(custom.reviewedByUserId ? { publishReviewedBy: custom.reviewedByUserId } : {}),
            ...(custom.reviewNote ? { publishReviewNote: custom.reviewNote } : {}),
          },
        }
      : {}),
  };
}

/** The requester and their session org, both required. */
function requesterInOrg(req: Request): { requesterId: string; orgId: string } {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("No org context");
  return { requesterId, orgId };
}

/** A custom connector of the requester's org, by registry id; anything else is "not found". */
async function customInOrg(id: string, orgId: string): Promise<ServerWithCustom & { custom: NonNullable<ServerWithCustom["custom"]> }> {
  const server = await prisma.mcpServer.findUnique({ where: { id }, include: { custom: true } });
  if (!server?.custom || server.custom.orgId !== orgId) throw notFound("Server not found");
  return server as ServerWithCustom & { custom: NonNullable<ServerWithCustom["custom"]> };
}

router.get("/credential-fields", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const data: Record<string, readonly CredentialField[]> = await getCredentialFieldsByServerType(getOrgId(req) ?? null);
  ok(res, data);
}));

router.get("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const orgId = getOrgId(req) ?? null;
  const requesterId = getRequesterId(req);
  const servers = await prisma.mcpServer.findMany({
    where: { OR: [{ custom: null }, ...(orgId ? [{ custom: { orgId } }] : [])] },
    include: { custom: true },
    orderBy: { name: "asc" },
  });
  // An approved custom connector is listed to its whole org; until then, to its author and the
  // org's admins only (they review it).
  const admin = !!requesterId && !!orgId && (await isOrgAdmin(requesterId, orgId));
  const listed = servers.filter(
    (s) => isVisibleInOrg(s, orgId) && !SPACES_SERVERS.has(s.type) && (!s.custom || s.custom.status === "approved" || admin || s.custom.ownerUserId === requesterId),
  );
  ok(res, listed.map((s) => catalogRow(s, admin || (!!requesterId && s.custom?.ownerUserId === requesterId))));
}));

router.post("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const { requesterId, orgId } = requesterInOrg(req);
  const { name, type, url, description, transport, credentialForm, launchConfigTemplate, httpConfigTemplate, healthcheckSpec, writeToolPolicy } = req.body as {
    name?: string;
    type?: string;
    url?: string;
    description?: string;
    transport?: string;
    credentialForm?: Prisma.InputJsonValue;
    launchConfigTemplate?: Prisma.InputJsonValue;
    httpConfigTemplate?: Prisma.InputJsonValue;
    healthcheckSpec?: Prisma.InputJsonValue;
    writeToolPolicy?: Prisma.InputJsonValue;
  };

  if (!name || typeof name !== "string" || name.trim().length === 0) throw badRequest("name is required");
  if (!type || typeof type !== "string" || type.trim().length === 0) throw badRequest("type is required");
  const serverType = type.trim();
  // A built-in connector is defined by its code (mcp/connector-definitions.ts): no row overrides it.
  if (isBuiltInConnector(serverType)) throw conflict(`"${serverType}" is a built-in connector; its definition is in code`);
  if (!url || typeof url !== "string" || url.trim().length === 0) throw badRequest("url is required");

  if (url.includes(MASKED_VALUE) || JSON.stringify(httpConfigTemplate)?.includes(MASKED_VALUE)) {
    throw badRequest("Reload the connector definition to edit masked values.");
  }
  const validationError = validateConnectorConfig({
    url,
    transport: transport === "stdio" ? "stdio" : "http",
    launchConfigTemplate,
    httpConfigTemplate,
  });
  if (validationError) throw badRequest(validationError);
  // What an admin could never approve isn't saved.
  if (!(await connectorApprovalTarget(serverType, httpConfigTemplate))) throw badRequest(NOT_APPROVABLE);

  const registry = {
    name: name.trim(),
    url: url.trim(),
    // An edit that doesn't send a description keeps it.
    ...(description !== undefined ? { description: typeof description === "string" && description.trim() ? description.trim() : null } : {}),
    transport: "http",
  };
  // Every create or edit is "pending": it runs for no one until an admin of the org approves
  // exactly this definition. An edit keeps the optional fields it doesn't send.
  const review = { status: "pending", reviewedByUserId: null, reviewedAt: null, reviewNote: null };
  const sent = {
    httpConfigTemplate: httpConfigTemplate as Prisma.InputJsonValue,
    ...(credentialForm !== undefined ? { credentialForm } : {}),
    ...(healthcheckSpec !== undefined ? { healthcheckSpec } : {}),
    ...(writeToolPolicy !== undefined ? { writeToolPolicy } : {}),
  };

  if (Buffer.byteLength(JSON.stringify({ ...registry, ...sent })) > MAX_DEFINITION_BYTES) {
    throw badRequest(`A connector's definition can be at most ${MAX_DEFINITION_BYTES / 1024} KB`);
  }

  const existing = await prisma.mcpServer.findUnique({ where: { type: serverType }, include: { custom: true } });
  // An edit that doesn't send the form keeps the saved one. Another org's connector is refused below.
  const missing = missingField(httpConfigTemplate, credentialForm !== undefined || existing?.custom?.orgId !== orgId ? credentialForm : existing.custom.credentialForm);
  if (missing) throw badRequest(`{{${missing}}} has no credential field. On Claw's MCP page, add a field named "${missing}".`);
  if (!existing) {
    const pending = await prisma.mcpServer.count({ where: { custom: { ownerUserId: requesterId, status: "pending" } } });
    if (pending >= MAX_PENDING_PER_PERSON) {
      throw conflict(`You already have ${pending} connectors waiting for review. Ask an org admin to review them first.`);
    }
    const server = await prisma.mcpServer
      .create({
        data: { ...registry, type: serverType, custom: { create: { ...sent, ...review, org: { connect: { id: orgId } }, ownerUserId: requesterId } } },
        include: { custom: true },
      })
      .catch((err: unknown) => {
        // Two creates of the same type at once: the type is unique.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw conflict(`A connector "${serverType}" already exists`);
        throw err;
      });
    await clearConnectorTools(serverType);
    await writeAuditLog({
      actorUserId: requesterId,
      eventType: "MCP_CONNECTOR_CREATED",
      targetId: server.id,
      description: `Created custom MCP connector ${server.type} (${server.name}) in org ${orgId}`,
      metadata: { type: server.type, orgId, httpConfigTemplate: server.custom?.httpConfigTemplate ?? null, credentialForm: server.custom?.credentialForm ?? null },
    });
    res.status(201).json({ success: true, data: catalogRow(server, true) });
    return;
  }

  // Another org's connector, or a registry row with no definition: the type is taken.
  if (!existing.custom || existing.custom.orgId !== orgId) throw conflict(`A connector "${serverType}" already exists`);
  if (existing.custom.ownerUserId !== requesterId && !(await isOrgAdmin(requesterId, orgId))) {
    throw forbidden("Only the connector's author or an org admin can edit it");
  }
  await takeBackAddress(orgId, existing.type);
  const server = await prisma.mcpServer.update({
    where: { id: existing.id },
    data: { ...registry, custom: { update: { ...sent, ...review } } },
    include: { custom: true },
  });
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_CONNECTOR_UPDATED",
    targetId: server.id,
    description: `Updated custom MCP connector ${server.type}; awaiting an org admin's approval again`,
    metadata: {
      type: server.type,
      orgId,
      before: { url: existing.url, httpConfigTemplate: existing.custom.httpConfigTemplate, credentialForm: existing.custom.credentialForm },
      after: { url: server.url, httpConfigTemplate: server.custom?.httpConfigTemplate ?? null, credentialForm: server.custom?.credentialForm ?? null },
    },
  });
  res.status(201).json({ success: true, data: catalogRow(server, true) });
}));

router.post("/:id/request-publish", guard({ who: ["user"], params: { id: connector.customOwn } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const { requesterId, orgId } = requesterInOrg(req);
  const server = await customInOrg(req.params.id, orgId);
  if (server.custom.status !== "rejected") throw badRequest(`Connector is ${server.custom.status}`);
  const updated = await prisma.mcpServer.update({
    where: { id: server.id },
    data: { custom: { update: { status: "pending", reviewedByUserId: null, reviewedAt: null, reviewNote: null } } },
    include: { custom: true },
  });
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_CONNECTOR_EDIT_REQUESTED",
    targetId: server.id,
    description: `Asked again for review of custom MCP connector ${server.type} in org ${orgId}`,
  });
  ok(res, catalogRow(updated, true));
}));

router.get("/publish-requests", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const { requesterId, orgId } = requesterInOrg(req);
  if (!(await isOrgAdmin(requesterId, orgId))) throw forbidden("Organization admin required");
  const servers = await prisma.mcpServer.findMany({
    where: { custom: { orgId, status: "pending" } },
    include: { custom: true },
    orderBy: { updatedAt: "desc" },
  });
  ok(res, servers.map((s) => catalogRow(s, true)));
}));

/** An admin of the connector's org reviews it (the requester's org; another org's is "not found"). */
async function reviewable(req: Request<{ id: string }>) {
  const { requesterId, orgId } = requesterInOrg(req);
  if (!(await isOrgAdmin(requesterId, orgId))) throw forbidden("Organization admin required");
  const server = await customInOrg(req.params.id, orgId);
  if (server.custom.status !== "pending") throw badRequest("No pending review for this connector");
  return { requesterId, orgId, server };
}

router.post("/publish-requests/:id/approve", guard({ who: ["user"], params: { id: connector.custom }, check: org.admin }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const { requesterId, orgId, server } = await reviewable(req);
  // The URLs it will reach must be public https (templated ones are checked by the MCP service
  // when it connects).
  const httpTemplate = isRecord(server.custom.httpConfigTemplate) ? server.custom.httpConfigTemplate : {};
  const urls = [server.url, httpTemplate["url"]].filter(
    (u): u is string => typeof u === "string" && u.trim() !== "" && !u.includes("{{"),
  );
  for (const url of urls) {
    try {
      await assertSafeOutboundUrl(url);
    } catch {
      throw badRequest(`Connector URL ${url} is not a public https endpoint`);
    }
  }
  // Approves exactly the version read above, and the one the admin reviewed when the page sends
  // it (`definitionUpdatedAt` from the catalog row): an edit in between makes this a conflict.
  const reviewedAt = (req.body as { definitionUpdatedAt?: unknown } | undefined)?.definitionUpdatedAt;
  if (typeof reviewedAt === "string" && new Date(reviewedAt).getTime() !== server.custom.updatedAt.getTime()) {
    throw conflict("The connector changed since you opened it; review it again");
  }
  // The admin's passkey approves its URL and header templates; the data plane keeps their hash.
  const target = await connectorApprovalTarget(server.type, httpTemplate);
  if (!target) throw badRequest(NOT_APPROVABLE);
  await requireAdminPasskey(req, "mcp-connector-approve", target);
  const { count } = await prisma.customConnector.updateMany({
    where: { mcpServerId: server.id, status: "pending", updatedAt: server.custom.updatedAt },
    data: { status: "approved", reviewedByUserId: requesterId, reviewedAt: new Date(), reviewNote: null },
  });
  if (count === 0) throw conflict("The connector changed since you opened it; review it again");
  const updated = await prisma.mcpServer.findUniqueOrThrow({ where: { id: server.id }, include: { custom: true } });
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_CONNECTOR_EDIT_APPROVED",
    targetId: server.id,
    description: `Approved custom MCP connector ${server.type} in org ${orgId}`,
    metadata: { type: server.type, orgId, httpConfigTemplate: server.custom.httpConfigTemplate },
  });
  ok(res, catalogRow(updated, true));
}));

router.post("/publish-requests/:id/reject", guard({ who: ["user"], params: { id: connector.custom }, check: org.admin }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const { requesterId, orgId, server } = await reviewable(req);
  const { note } = req.body as { note?: string };
  await takeBackAddress(orgId, server.type);
  const updated = await prisma.mcpServer.update({
    where: { id: server.id },
    data: { custom: { update: { status: "rejected", reviewedByUserId: requesterId, reviewedAt: new Date(), reviewNote: typeof note === "string" ? note : null } } },
    include: { custom: true },
  });
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_CONNECTOR_EDIT_REJECTED",
    targetId: server.id,
    description: `Rejected custom MCP connector ${server.type} in org ${orgId}`,
  });
  ok(res, catalogRow(updated, true));
}));

router.delete("/:id", guard({ who: ["user"], params: { id: connector.customEdit } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const { requesterId, orgId } = requesterInOrg(req);
  const server = await customInOrg(req.params.id, orgId);
  await takeBackAddress(orgId, server.type);
  await prisma.mcpServer.delete({ where: { id: server.id } });
  // The definition as it was, so a deleted connector can be restored from the audit log.
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_CONNECTOR_DELETED",
    targetId: server.id,
    description: `Deleted custom MCP connector ${server.type} (${server.name}) in org ${orgId}`,
    metadata: {
      type: server.type,
      name: server.name,
      url: server.url,
      httpConfigTemplate: server.custom.httpConfigTemplate,
      credentialForm: server.custom.credentialForm,
    },
  });
  ok(res);
}));

export { router as serversRouter, missingField, validateConnectorConfig };
