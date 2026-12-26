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
 * it; any edit puts it back to "pending". Built-in rows can't be created, edited or deleted here.
 */
import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { asyncHandler, ok, badRequest, unauthorized, forbidden, notFound, conflict } from "../lib/http.js";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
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
import { isBuiltInConnector, isVisibleInOrg } from "../lib/connector-visibility.js";
import { SPACES_SERVERS } from "../lib/spaces-session-server-types.js";
import { requireAdminPasskey } from "../lib/admin-passkey.js";
import { connectorApprovalTarget } from "xyne-claw-shared/mcp/connector-address";

const router = Router();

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

/** Header and URL parameter names that carry a credential. */
const SECRET_NAME =
  /^(key|code)$|(^|[-_])(auth|authorization|cookie|sig|signature|pat)$|(api[-_]?key|access[-_]?key|token|secret|password|credentials?)$|(?<!sort|project|idempotency)[-_]key$/i;
/** A credential's value: `{{field}}`s only, after a scheme word (Bearer) or a name (`session=`) at most. */
const FIELDS_ONLY = /^\s*([a-z-]{1,16}\s+)?(([\w.-]+=)?\{\{[^{}]+\}\}[:;,\s]*)+$/i;
const QUERY_VALUE = /[?&]([^=&#]+)=([^&#]*)/g;
const URL_LOGIN = /^\s*[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i;
const headersOf = (http: Record<string, unknown>) => Object.entries(isRecord(http["headers"]) ? http["headers"] : {});
const fieldsIn = (text: unknown) => String(text).match(/\{\{[^{}]+\}\}/g)?.join(" ");

/** Why `http` can't be saved as it is: a credential typed into a header or the URL. Null when there is none. */
function typedSecretError(http: Record<string, unknown>): string | null {
  const url = String(http["url"] ?? "");
  if (URL_LOGIN.test(url)) return "Leave the login out of the URL: send credentials in a header, from a credential field";
  const parameters = [...url.matchAll(QUERY_VALUE)].map(([, name, value]) => [name!, value] as const);
  const name = [...headersOf(http), ...parameters].find(([n, v]) => SECRET_NAME.test(n) && String(v ?? "").trim() !== "" && !FIELDS_ONLY.test(String(v)))?.[0];
  return name ? `The value of "${name}" can't be typed here. In Claw's web app, add a credential field for it and write its {{field}} instead, for example Bearer {{token}}.` : null;
}

/** `url` for the audit log: its origin and the names of its parameters. */
function shownUrl(url: string): string {
  const names = [...url.matchAll(QUERY_VALUE)].map(([, name]) => name);
  const origin = /^\s*([a-z][a-z0-9+.-]*:\/\/)(?:[^/?#]*@)?([^/?#]*)/i.exec(url);
  return `${origin ? `${origin[1]}${origin[2]}` : (fieldsIn(url) ?? "•••")}${names.length ? `?${names.join("&")}` : ""}`;
}

/** A connector's HTTP config for the audit log: its shape, with each header's `{{field}}`s and no typed value. */
function shownHttpConfig(template: unknown): Prisma.InputJsonValue | null {
  if (!isRecord(template)) return null;
  const headers = Object.fromEntries(headersOf(template).map(([name, value]) => [name, fieldsIn(value) ?? "•••"]));
  return { url: shownUrl(String(template["url"] ?? "")), headers };
}

/**
 * A custom connector's config: http only. A stdio connector would spawn a process inside the
 * gateway from database text, so stdio connectors exist only as code-reviewed adapters.
 */
function validateConnectorConfig(input: {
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
  return typedSecretError(http);
}

type ServerWithCustom = Prisma.McpServerGetPayload<{ include: { custom: true } }>;

/**
 * A catalog row for the UI. A custom connector's definition and review state come from its
 * CustomConnector row; `connectorMeta` keeps the shape the UI reads (owner, publish status).
 */
function catalogRow(server: ServerWithCustom) {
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
          httpConfigTemplate: custom.httpConfigTemplate,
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
  const servers = await prisma.mcpServer.findMany({ include: { custom: true }, orderBy: { name: "asc" } });
  // An approved custom connector is listed to its whole org; until then, to its author and the
  // org's admins only (they review it).
  const admin = !!requesterId && !!orgId && (await isOrgAdmin(requesterId, orgId));
  const listed = servers.filter(
    (s) => isVisibleInOrg(s, orgId) && !SPACES_SERVERS.has(s.type) && (!s.custom || s.custom.status === "approved" || admin || s.custom.ownerUserId === requesterId),
  );
  ok(res, listed.map(catalogRow));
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

  const existing = await prisma.mcpServer.findUnique({ where: { type: serverType }, include: { custom: true } });
  // A new name or description on the same HTTP config: the config is kept as it was saved.
  const stored = existing?.custom?.orgId === orgId && url.trim() === existing.url ? existing.custom.httpConfigTemplate : undefined;
  const unchanged = !!stored && !launchConfigTemplate && (httpConfigTemplate === undefined || canonicalJson(httpConfigTemplate) === canonicalJson(stored));
  const refused = unchanged
    ? null
    : (validateConnectorConfig({ transport: transport === "stdio" ? "stdio" : "http", launchConfigTemplate, httpConfigTemplate }) ?? typedSecretError({ url }));
  if (refused) throw badRequest(refused);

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
    httpConfigTemplate: (unchanged ? stored : httpConfigTemplate) as Prisma.InputJsonValue,
    ...(credentialForm !== undefined ? { credentialForm } : {}),
    ...(healthcheckSpec !== undefined ? { healthcheckSpec } : {}),
    ...(writeToolPolicy !== undefined ? { writeToolPolicy } : {}),
  };

  if (!existing) {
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
    await writeAuditLog({
      actorUserId: requesterId,
      eventType: "MCP_CONNECTOR_CREATED",
      targetId: server.id,
      description: `Created custom MCP connector ${server.type} (${server.name}) in org ${orgId}`,
      metadata: { type: server.type, orgId, httpConfigTemplate: shownHttpConfig(server.custom?.httpConfigTemplate), credentialForm: server.custom?.credentialForm ?? null },
    });
    res.status(201).json({ success: true, data: catalogRow(server) });
    return;
  }

  // Another org's connector, or a registry row with no definition: the type is taken.
  if (!existing.custom || existing.custom.orgId !== orgId) throw conflict(`A connector "${serverType}" already exists`);
  if (existing.custom.ownerUserId !== requesterId && !(await isOrgAdmin(requesterId, orgId))) {
    throw forbidden("Only the connector's author or an org admin can edit it");
  }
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
      before: { url: shownUrl(existing.url), httpConfigTemplate: shownHttpConfig(existing.custom.httpConfigTemplate), credentialForm: existing.custom.credentialForm },
      after: { url: shownUrl(server.url), httpConfigTemplate: shownHttpConfig(server.custom?.httpConfigTemplate), credentialForm: server.custom?.credentialForm ?? null },
    },
  });
  res.status(201).json({ success: true, data: catalogRow(server) });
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
  ok(res, catalogRow(updated));
}));

router.get("/publish-requests", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const { requesterId, orgId } = requesterInOrg(req);
  if (!(await isOrgAdmin(requesterId, orgId))) throw forbidden("Organization admin required");
  const servers = await prisma.mcpServer.findMany({
    where: { custom: { orgId, status: "pending" } },
    include: { custom: true },
    orderBy: { updatedAt: "desc" },
  });
  ok(res, servers.map(catalogRow));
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
  // The admin's passkey approves where it goes; the data plane keeps that address.
  const target = connectorApprovalTarget(server.type, String(httpTemplate["url"] ?? ""));
  if (!target) throw badRequest("The connector's URL must start with a fixed https host");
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
    metadata: { type: server.type, orgId, httpConfigTemplate: shownHttpConfig(server.custom.httpConfigTemplate) },
  });
  ok(res, catalogRow(updated));
}));

router.post("/publish-requests/:id/reject", guard({ who: ["user"], params: { id: connector.custom }, check: org.admin }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const { requesterId, orgId, server } = await reviewable(req);
  const { note } = req.body as { note?: string };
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
  ok(res, catalogRow(updated));
}));

router.delete("/:id", guard({ who: ["user"], params: { id: connector.customEdit } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const { requesterId, orgId } = requesterInOrg(req);
  const server = await customInOrg(req.params.id, orgId);
  await prisma.mcpServer.delete({ where: { id: server.id } });
  // The definition as it was, so a deleted connector can be restored from the audit log (typed values aside).
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_CONNECTOR_DELETED",
    targetId: server.id,
    description: `Deleted custom MCP connector ${server.type} (${server.name}) in org ${orgId}`,
    metadata: {
      type: server.type,
      name: server.name,
      url: shownUrl(server.url),
      httpConfigTemplate: shownHttpConfig(server.custom.httpConfigTemplate),
      credentialForm: server.custom.credentialForm,
    },
  });
  ok(res);
}));

export { router as serversRouter, shownHttpConfig, validateConnectorConfig };
