 
 import type { CustomConnector, McpServer } from "@prisma/client";
import { prisma } from "../db.js";
import type {
  CredentialField,
  HttpLaunchConfig,
  PennyDropTool,
  ResolvedConnectorDefinition,
  StdioLaunchConfig,
  WriteToolPolicy,
} from "./types.js";
import { STATIC_ADAPTERS } from "./static-adapters.js";
import { connectorAccessSelect, isUsableInOrg, userOrgId } from "../lib/connector-visibility.js";
import { isOffInOrg } from "../lib/deployment-connectors.js";
import { applyTemplate } from "xyne-claw-shared/mcp/connectors/launch";

import { createLogger } from "../logger.js";
const log = createLogger("connector-definitions");

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function parseCredentialFields(row: CustomConnector): CredentialField[] {
  const fields = asRecord(row.credentialForm)["fields"];
  if (!Array.isArray(fields)) return [];
  return fields
    .filter((f): f is Record<string, unknown> => !!f && typeof f === "object" && !Array.isArray(f))
    .map((f): CredentialField => ({
      name: String(f["name"] ?? ""),
      label: String(f["label"] ?? f["name"] ?? ""),
      type: f["type"] === "password" ? "password" : "text",
      placeholder: String(f["placeholder"] ?? ""),
      optional: Boolean(f["optional"] ?? false),
    }))
    .filter((f) => f.name.length > 0);
}

function parseHealthCheck(row: CustomConnector): PennyDropTool {
  const spec = asRecord(row.healthcheckSpec);
  const name = spec["name"];
  const params = asRecord(spec["params"]);
  if (typeof name === "string" && name.length > 0) return { name, params };
  return { name: "ping", params: {} };
}

/**
 * A catalog connector's write policy. Approval is default-deny: with no policy
 * every tool asks. "denylist" lists the tools that run without approval (its
 * reads); "allowlist" (the old "these are the writes") no longer lets the
 * unlisted tools through, so it asks for every tool too; "allowAll" is an
 * admin's explicit choice that nothing asks.
 */
function parseWritePolicy(row: CustomConnector): WriteToolPolicy {
  const raw = asRecord(row.writeToolPolicy);
  const tools = Array.isArray(raw["tools"]) ? raw["tools"].map((t) => String(t)) : [];
  const modeRaw = String(raw["mode"] ?? "allAsk");
  const mode = (modeRaw === "denylist" || modeRaw === "allowlist" || modeRaw === "allowAll")
    ? modeRaw
    : "allAsk";
  return { mode, tools };
}

function writeToolsFromPolicy(policy: WriteToolPolicy): readonly string[] {
  if (policy.mode === "allowlist") return policy.tools ?? [];
  return [];
}

export function isWriteToolUnderPolicy(
  policy: WriteToolPolicy | undefined,
  tool: string,
): boolean {
  if (!policy) return false;
  const tools = policy.tools ?? [];
  switch (policy.mode) {
    case "allAsk":
      return true;
    case "allowAll":
      return false;
    case "denylist":
      return !tools.includes(tool);
    case "allowlist":
    default:
      return true;
  }
}

/**
 * Whether a call needs the user's approval. Default-deny: a tool runs without
 * approval only if the connector lists it as a read (the adapter's `readTools`, or
 * a catalog connector's "denylist" policy) or as a self-scoped write (`selfScopedWrites`:
 * it changes only the caller's own private data). No definition: it asks.
 */
export function isWriteTool(definition: ResolvedConnectorDefinition | undefined, tool: string): boolean {
  if (!definition) return true;
  if (definition.selfScopedWrites?.includes(tool)) return false;
  if (definition.writePolicy) return isWriteToolUnderPolicy(definition.writePolicy, tool);
  return !definition.readTools.includes(tool);
}

/** The listed tools that need approval (isWriteTool), for a server's listing. */
export function effectiveWriteTools(
  definition: ResolvedConnectorDefinition | undefined,
  allToolNames: readonly string[],
): readonly string[] {
  return allToolNames.filter((name) => isWriteTool(definition, name));
}

/** A custom connector's definition: always http (never a process spawned from database text). */
function buildDynamicDefinition(server: McpServer, row: CustomConnector): ResolvedConnectorDefinition {
  const writePolicy = parseWritePolicy(row);
  const http = asRecord(row.httpConfigTemplate);
  const headersTemplate = asRecord(http["headers"]);
  return {
    type: server.type,
    transport: "http",
    credentialFields: parseCredentialFields(row),
    healthCheck: parseHealthCheck(row),
    writeTools: writeToolsFromPolicy(writePolicy),
    readTools: writePolicy.mode === "denylist" ? (writePolicy.tools ?? []) : [],
    // No selfScopedWrites: only code-defined adapters may declare them.
    writePolicy,
    staticTools: [],
    forwardFiles: server.forwardFiles === true,
    httpTemplate: {
      url: String(http["url"] ?? ""),
      headers: Object.fromEntries(Object.entries(headersTemplate).map(([k, v]) => [k, String(v)])),
      fallbackUrl: server.url,
    },
    buildStdioCommand(): StdioLaunchConfig {
      return { cmd: "", args: [], env: {} };
    },
    buildHttpConfig(credentials): HttpLaunchConfig {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(headersTemplate)) headers[k] = applyTemplate(String(v), credentials);
      const templatedUrl = applyTemplate(String(http["url"] ?? ""), credentials).trim();
      return { url: templatedUrl || server.url, headers };
    },
  };
}

function fromStaticAdapter(serverType: string): ResolvedConnectorDefinition | undefined {
  const adapter = STATIC_ADAPTERS[serverType];
  if (!adapter) return undefined;
  return {
    type: adapter.type,
    transport: adapter.transport,
    credentialFields: [...adapter.credentialFields],
    healthCheck: adapter.healthCheck,
    writeTools: adapter.writeTools ?? [],
    readTools: adapter.readTools ?? [],
    selfScopedWrites: adapter.selfScopedWrites ?? [],
    staticTools: adapter.staticTools ?? [],
    forwardFiles: adapter.forwardFiles ?? false,
    buildStdioCommand(credentials): StdioLaunchConfig {
      if (adapter.transport !== "stdio") return { cmd: "", args: [], env: {} };
      const cmd = adapter.buildCommand(credentials);
      return { cmd: cmd.cmd, args: cmd.args, env: cmd.env, ...(cmd.files ? { files: cmd.files } : {}) };
    },
    buildHttpConfig(credentials): HttpLaunchConfig {
      if (adapter.transport !== "http") return { url: "", headers: {} };
      return adapter.buildHttpUrl(credentials);
    },
  };
}

/**
 * A connector's definition, as used in `orgId`.
 *
 * A built-in connector (one with a code adapter) is defined by its code only: no database row can
 * change its launch, URL, credentials form, health check or read list. A custom connector comes
 * from its CustomConnector row, and only in its own org, once that org's admin approved it
 * (lib/connector-visibility.ts isUsableInOrg). `orgId` is the org of the run, person or request
 * using it; null finds built-ins only.
 */
export async function resolveConnectorDefinition(serverType: string, orgId: string | null): Promise<ResolvedConnectorDefinition | undefined> {
  const builtIn = fromStaticAdapter(serverType);
  if (builtIn) return builtIn;
  const server = await prisma.mcpServer.findUnique({ where: { type: serverType }, include: { custom: true } });
  if (!server?.custom || !isUsableInOrg(server, orgId)) return undefined;
  return buildDynamicDefinition(server, server.custom);
}

/** As used by `userId`, in their own org (User.orgId): for code that has the person, not the org. */
export async function resolveConnectorDefinitionForUser(serverType: string, userId: string): Promise<ResolvedConnectorDefinition | undefined> {
  return fromStaticAdapter(serverType) ?? resolveConnectorDefinition(serverType, await userOrgId(userId));
}

export async function hasConnectorDefinition(serverType: string, orgId: string | null): Promise<boolean> {
  return (await resolveConnectorDefinition(serverType, orgId)) !== undefined;
}

/** Credential fields by type, for the connectors usable in `orgId`. */
export async function getCredentialFieldsByServerType(orgId: string | null): Promise<Record<string, readonly CredentialField[]>> {
  const map: Record<string, readonly CredentialField[]> = {};
  for (const [type, adapter] of Object.entries(STATIC_ADAPTERS)) if (!isOffInOrg(type, orgId)) map[type] = adapter.credentialFields;
  if (!orgId) return map;
  const rows = await prisma.mcpServer.findMany({ where: { custom: { orgId, status: "approved" } }, select: connectorAccessSelect });
  for (const row of rows) {
    const resolved = await resolveConnectorDefinition(row.type, orgId);
    if (resolved) map[row.type] = resolved.credentialFields;
  }
  return map;
}
