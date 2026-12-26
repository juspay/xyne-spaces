/**
 * A connection's MCP server launch, built from its connector and credentials.
 * claw-auth builds it for the calls it makes itself; the MCP service builds it
 * for a run's dispatched call, from credentials claw-auth never opened.
 */
import { CONNECTOR_CREDENTIALS_ENV, CONNECTOR_TOOLS_SERVER, CONNECTOR_TYPE_ENV } from "../connector-tools/index.js";
import { BUILTIN_SERVER_CMD, type LaunchSpec } from "../protocol.js";
import { STATIC_ADAPTERS } from "./static-adapters.js";
import { KNOWLEDGE_BASE_SERVER_TYPE, knowledgeBaseLaunch } from "../spaces-tools/knowledge-base/launch.js";

/** An http connector defined in the catalog (mcp_servers row): `{{field}}` / `{{b64:field}}` templates. */
export interface HttpTemplate {
  url: string;
  headers: Record<string, string>;
  /** The row's URL, used when the templated URL is empty. */
  fallbackUrl: string;
}

/** How to start the server for a dispatched call. */
export interface ConnectorSpec {
  serverType: string;
  /** A catalog-defined http connector; otherwise the code adapter for `serverType`. */
  httpTemplate?: HttpTemplate;
  /** Claw's own tools for the connector (connector-tools-server) instead of its upstream server. */
  connectorTools?: boolean;
  credentials: {
    /** Handle of the connection's stored credentials; the data plane opens it into `opened`. */
    sealed?: string;
    opened?: Record<string, unknown>;
    /** Credentials claw-auth issued for this call (Spaces agent tokens, bot tokens); win over stored ones. */
    inline?: Record<string, unknown>;
    /** Values used where the stored credentials leave a field empty (e.g. the deployment's Bitbucket URL). */
    defaults?: Record<string, unknown>;
  };
}

/** Fill `{{field}}` and `{{b64:field}}` from the credentials. */
export function applyTemplate(template: string, credentials: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.:-]+)\s*\}\}/g, (_m, token: string) => {
    if (token.startsWith("b64:")) {
      return Buffer.from(String(credentials[token.slice(4)] ?? "")).toString("base64");
    }
    return String(credentials[token] ?? "");
  });
}

/** The credentials a dispatched call runs with: stored (opened), then issued, then defaults for empty fields. */
export function connectorCredentials(spec: ConnectorSpec): Record<string, unknown> {
  const credentials: Record<string, unknown> = { ...(spec.credentials.opened ?? {}), ...(spec.credentials.inline ?? {}) };
  for (const [k, v] of Object.entries(spec.credentials.defaults ?? {})) {
    if (credentials[k] === undefined || credentials[k] === null || credentials[k] === "") credentials[k] = v;
  }
  return credentials;
}

/** Launch for a connection; throws when the connector has no adapter. */
export function buildConnectorLaunch(spec: ConnectorSpec, credentials: Record<string, unknown>): LaunchSpec {
  if (spec.serverType === KNOWLEDGE_BASE_SERVER_TYPE) return knowledgeBaseLaunch(credentials);
  if (spec.connectorTools) {
    return {
      transport: "stdio",
      cmd: BUILTIN_SERVER_CMD,
      args: [CONNECTOR_TOOLS_SERVER],
      env: { [CONNECTOR_TYPE_ENV]: spec.serverType, [CONNECTOR_CREDENTIALS_ENV]: JSON.stringify(credentials) },
    };
  }
  if (spec.httpTemplate) {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(spec.httpTemplate.headers)) headers[k] = applyTemplate(v, credentials);
    const url = applyTemplate(spec.httpTemplate.url, credentials).trim() || spec.httpTemplate.fallbackUrl;
    if (!url) throw new Error(`Missing HTTP URL for ${spec.serverType}`);
    return { transport: "http", url, headers };
  }
  const adapter = STATIC_ADAPTERS[spec.serverType];
  if (!adapter) throw new Error(`No connector definition for server type: ${spec.serverType}`);
  if (adapter.transport === "http") {
    const { url, headers } = adapter.buildHttpUrl(credentials);
    if (!url) throw new Error(`Missing HTTP URL in connector definition for ${spec.serverType}`);
    return { transport: "http", url, headers };
  }
  const { cmd, args, env, files, connectsTo } = adapter.buildCommand(credentials);
  if (!cmd) throw new Error(`Missing stdio command in connector definition for ${spec.serverType}`);
  return { transport: "stdio", cmd, args: [...args], env, ...(files ? { files } : {}), ...(connectsTo ? { connectsTo } : {}) };
}
