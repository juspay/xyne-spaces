import type {
  AgentMcpConnectionMeta,
  CredentialField,
  HealthResult,
  McpServer,
  UserConnection,
} from './clawMcpTypes';
import { clawApiRequest } from './clawRequest';
import {
  clawAdminRequest,
  clawConnectionHeaders,
  clawConnectorBox,
  clawOAuthStartSignature,
  credentialPlace,
  signedInPasskeyUser,
  type ConnectorRef,
  type CredentialIntake,
  type CredentialPlace,
} from './clawDevice';
import { currentOAuthReturnTo } from '../../routes/AIScreen/library/shared/pickers/mcp/oauthReturnTo';
import { appHandback } from './clawOAuthHandback';

/**
 * What a save to `place` sends for a connector's typed fields: `{ box }`, encrypted in this browser
 * for the data plane (`intakePath` must name `place`) and signed by its device, also when there was
 * nothing to type. claw-auth never sees the values.
 */
export async function connectorCredentialsBody(
  intakePath: string,
  userId: string,
  place: CredentialPlace,
  credentials: Record<string, string>,
): Promise<{ box: Awaited<ReturnType<typeof clawConnectorBox>> }> {
  const typed = Object.fromEntries(Object.entries(credentials).filter(([, v]) => v.trim() !== ''));
  const intake = await clawApiRequest<CredentialIntake>(intakePath, { userId });
  return { box: await clawConnectorBox(intake, place, typed) };
}

/** All registered MCP servers/connectors (the catalog). */
export function listMcpServers(): Promise<McpServer[]> {
  return clawApiRequest<McpServer[]>('/servers');
}

/** The current user's active MCP connections. */
export function listMcpConnections(userId: string): Promise<UserConnection[]> {
  return clawApiRequest<UserConnection[]>(`/users/${encodeURIComponent(userId)}/connections`);
}

/**
 * Live reachability check of one of the user's own connections. `headers` carries this browser's
 * `connection` signature (clawConnectionHeaders, owner "user", action "health"): the data plane
 * opens the credential only for it.
 */
export function checkMcpHealth(
  userId: string,
  connectionId: string,
  headers: Record<string, string>,
): Promise<HealthResult> {
  return clawApiRequest<HealthResult>(
    `/users/${encodeURIComponent(userId)}/connections/${encodeURIComponent(connectionId)}/health`,
    { userId, headers },
  );
}

/**
 * After a connection is created or reconnected: list its tools through the data plane, which
 * records them in the tool catalog (the agent-config tool picker reads it). This browser signs
 * the list (a `connection` signature, owner "user", action "list") without prompting: when it
 * isn't approved, or anything fails, this does nothing (a run's own listing fills the catalog).
 */
export async function syncMcpConnectionTools(
  userId: string,
  connection: { id: string; serverType: string },
): Promise<void> {
  try {
    const headers = await clawConnectionHeaders({
      server: connection.serverType,
      owner: 'user',
      action: 'list',
    });
    await clawApiRequest<unknown>(
      `/users/${encodeURIComponent(userId)}/connections/${encodeURIComponent(connection.id)}/tools`,
      { method: 'POST', body: JSON.stringify({}), userId, headers },
    );
  } catch {
    // Best-effort.
  }
}

const oauthReturnsSynced = new Set<string>();

/**
 * When this page is an OAuth connect landing back (`?<type>_connected=true`), sync that
 * connection's tools (syncMcpConnectionTools). Once per landing, however many components ask.
 * Resolves true when it tried.
 */
export async function syncMcpToolsAfterOAuthReturn(userId: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const connectedKey = [...params.keys()].find(key => key.endsWith('_connected'));
  if (!connectedKey || params.get(connectedKey) !== 'true') return false;
  const serverType = connectedKey.slice(0, -'_connected'.length);
  const landing = `${userId}|${window.location.pathname}|${window.location.search}`;
  if (!serverType || oauthReturnsSynced.has(landing)) return false;
  oauthReturnsSynced.add(landing);
  try {
    const connection = (await listMcpConnections(userId)).find(
      c => c.mcpServer.type === serverType,
    );
    if (connection) await syncMcpConnectionTools(userId, { id: connection.id, serverType });
  } catch {
    // Best-effort.
  }
  return true;
}

/**
 * syncMcpConnectionTools for an agent-pinned connection (owner `agent:<slug>:<instance>`): after
 * it is created or its credentials replaced. Silent and best-effort the same way.
 */
export async function syncAgentMcpConnectionTools(
  slug: string,
  requesterId: string,
  mcpServerType: string,
  instanceSlug: string,
): Promise<void> {
  try {
    const headers = await clawConnectionHeaders({
      server: mcpServerType,
      owner: `agent:${slug}:${instanceSlug}`,
      action: 'list',
    });
    await clawApiRequest<unknown>(
      `/agents/${encodeURIComponent(slug)}/mcp/connections/${encodeURIComponent(mcpServerType)}/${encodeURIComponent(instanceSlug)}/tools`,
      { method: 'POST', body: JSON.stringify({}), userId: requesterId, headers },
    );
  } catch {
    // Best-effort.
  }
}

export interface McpAvailability {
  readonly mcpServerId: string;
  readonly type: string;
  /** This user has their own connection. */
  readonly personal: boolean;
  /** An org or deployment-wide credential the runtime falls back to. */
  readonly org: boolean;
}

/** Which connectors will actually work for this user, own key or not. */
export function listMcpAvailability(userId: string): Promise<McpAvailability[]> {
  return clawApiRequest<McpAvailability[]>(
    `/users/${encodeURIComponent(userId)}/connections/availability`,
  );
}

export function listAgentMcpConnections(
  slug: string,
  requesterId: string,
): Promise<AgentMcpConnectionMeta[]> {
  return clawApiRequest(`/agents/${encodeURIComponent(slug)}/mcp/connections`, {
    userId: requesterId,
  });
}

export async function deleteAgentMcpConnection(
  slug: string,
  requesterId: string,
  mcpServerType: string,
  instanceSlug: string,
): Promise<void> {
  await clawApiRequest(
    `/agents/${encodeURIComponent(slug)}/mcp/connections/${encodeURIComponent(mcpServerType)}/${encodeURIComponent(instanceSlug)}`,
    { method: 'DELETE', userId: requesterId },
  );
}

export interface AgentMcpConnectionInput {
  server: ConnectorRef;
  /** Instance id, `default` for the first; it names the tool prefix at runtime. */
  instanceSlug: string;
  credentials: Record<string, string>;
  /** Omit on a credentials-only update so the saved label survives. */
  displayName?: string;
}

/** Creates or replaces one agent-pinned instance; the server verifies the credentials first. */
export async function upsertAgentMcpConnection(
  agent: { id: string; slug: string },
  requesterId: string,
  { server, instanceSlug, credentials, ...input }: AgentMcpConnectionInput,
): Promise<AgentMcpConnectionMeta> {
  const path = `/agents/${encodeURIComponent(agent.slug)}/mcp/connections`;
  const query = new URLSearchParams({ mcpServerType: server.type, slug: instanceSlug });
  const box = await connectorCredentialsBody(
    `${path}/intake?${query.toString()}`,
    requesterId,
    credentialPlace.agentConnector(agent.id, server, instanceSlug),
    credentials,
  );
  return clawApiRequest<AgentMcpConnectionMeta>(path, {
    method: 'POST',
    body: JSON.stringify({ ...input, ...box, mcpServerType: server.type, slug: instanceSlug }),
    userId: requesterId,
  });
}

/** Live check of one agent-pinned connection; probes under an isolated session key, so it never touches the caller's own session. */
export async function checkAgentMcpHealth(
  slug: string,
  requesterId: string,
  mcpServerType: string,
  instanceSlug: string,
): Promise<HealthResult> {
  // From a click: this browser signs the check (owner agent:<slug>:<instance>), asking for the
  // passkey first when it isn't approved.
  const headers = await clawConnectionHeaders(
    { server: mcpServerType, owner: `agent:${slug}:${instanceSlug}`, action: 'health' },
    signedInPasskeyUser(),
  );
  return clawApiRequest<HealthResult>(
    `/agents/${encodeURIComponent(slug)}/mcp/connections/${encodeURIComponent(mcpServerType)}/${encodeURIComponent(instanceSlug)}/health`,
    { userId: requesterId, headers },
  );
}

/**
 * Start an OAuth connect flow for a connector and return the consent URL.
 *
 * Every OAuth connector — google, microsoft and any `oauth: true` type —
 * exposes `/oauth/<type>/authorize` and answers with `{ authUrl }`; the caller
 * redirects the browser there. Mirrors claw's own connect path rather than
 * inventing a second one, so both UIs start the identical flow. This browser
 * signs the start, for the credential claw-auth names (`…/intake`).
 */
export async function startMcpOAuth(userId: string, serverType: string): Promise<string> {
  const path = `/users/${encodeURIComponent(userId)}/oauth/${encodeURIComponent(serverType)}`;
  const intake = await clawApiRequest<CredentialIntake>(`${path}/intake`, { userId });
  const deviceSignature = await clawOAuthStartSignature(intake, serverType);
  const data = await clawApiRequest<{ authUrl: string }>(`${path}/authorize`, {
    method: 'POST',
    body: JSON.stringify({
      deviceSignature,
      returnTo: currentOAuthReturnTo(),
      app: await appHandback(),
    }),
    userId,
  });
  return data.authUrl;
}

/**
 * Create (or replace) a connection. `credentials` is empty for connectors that need none and
 * carries the connector's own fields (url, token, …) for the ones that do, encrypted before they
 * leave the browser (connectorCredentialsBody). Then syncs its tools
 * into the catalog (syncMcpConnectionTools: silent, best-effort, not awaited).
 */
export async function createMcpConnection(
  userId: string,
  server: ConnectorRef,
  credentials: Record<string, string> = {},
): Promise<UserConnection> {
  const path = `/users/${encodeURIComponent(userId)}/connections`;
  const box = await connectorCredentialsBody(
    `${path}/intake?mcpServerId=${encodeURIComponent(server.id)}`,
    userId,
    credentialPlace.userConnector(server),
    credentials,
  );
  const connection = await clawApiRequest<UserConnection>(path, {
    method: 'POST',
    body: JSON.stringify({ mcpServerId: server.id, ...box }),
    userId,
  });
  void syncMcpConnectionTools(userId, {
    id: connection.id,
    serverType: connection.mcpServer.type,
  });
  return connection;
}

/**
 * The fields a connector needs, preferring its saved form and falling back to
 * deriving them from its JSON credential schema. Mirrors claw's resolution
 * order so the same connector asks for the same things in both UIs.
 */
export function mcpCredentialFields(server: McpServer): CredentialField[] {
  const saved = server.credentialForm?.fields ?? [];
  if (saved.length > 0) return saved;

  const schema = server.credentialSchema;
  if (!schema || typeof schema !== 'object') return [];
  const properties = (schema as { properties?: unknown }).properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return [];

  const rawRequired = (schema as { required?: unknown }).required;
  const required = new Set(Array.isArray(rawRequired) ? rawRequired.map(String) : []);

  const asText = (value: unknown, fallback: string): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;

  return Object.entries(properties as Record<string, unknown>).map(([name, raw]) => {
    const property =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    return {
      name,
      label: asText(property['title'] ?? property['label'], name),
      type: property['format'] === 'password' || property['secret'] === true ? 'password' : 'text',
      placeholder: asText(property['placeholder'], ''),
      optional: !required.has(name),
    } satisfies CredentialField;
  });
}

/** Remove one of the user's connections. */
export function deleteMcpConnection(userId: string, connectionId: string): Promise<unknown> {
  return clawApiRequest<unknown>(
    `/users/${encodeURIComponent(userId)}/connections/${encodeURIComponent(connectionId)}`,
    { method: 'DELETE', userId },
  );
}

/**
 * True when a connector can only be connected by typing credentials into a
 * form. Those live in claw's own MCP page; here the button points there rather
 * than creating a credential-less connection that would sit permanently
 * unhealthy.
 */
export function mcpRequiresCredentials(
  server: McpServer,
  /**
   * Fields resolved from the server-side registry (useMcpCredentialFields).
   * Pass these whenever they are available: `mcp_servers.credentialForm` is
   * nullable and unset in some environments for connectors whose fields live
   * only in code, and deciding from the columns alone then skips the form and
   * posts an empty credential bag.
   */
  resolvedFields?: readonly CredentialField[],
): boolean {
  if (server.oauth) return false;
  if (server.type === 'google' || server.type === 'microsoft') {
    return false;
  }
  if (resolvedFields) return resolvedFields.length > 0;
  const hasFormFields = (server.credentialForm?.fields?.length ?? 0) > 0;
  const hasSchema = !!server.credentialSchema && Object.keys(server.credentialSchema).length > 0;
  return hasFormFields || hasSchema;
}

/** Connector provenance, as claw records it in `connectorMeta`. */
export interface McpConnectorMeta {
  scope?: string;
  publishStatus?: string;
  ownerUserId?: string;
  publishReviewNote?: string;
}

export function mcpConnectorMeta(server: McpServer): McpConnectorMeta {
  const meta = server.connectorMeta;
  if (!meta || typeof meta !== 'object') return {};
  const read = (key: string): string | undefined => {
    const value = meta[key];
    return typeof value === 'string' ? value : undefined;
  };
  const scope = read('scope');
  const publishStatus = read('publishStatus');
  const ownerUserId = read('ownerUserId');
  const publishReviewNote = read('publishReviewNote');
  return {
    ...(scope !== undefined ? { scope } : {}),
    ...(publishStatus !== undefined ? { publishStatus } : {}),
    ...(ownerUserId !== undefined ? { ownerUserId } : {}),
    ...(publishReviewNote !== undefined ? { publishReviewNote } : {}),
  };
}

/** A custom (org) connector; built-ins are defined in code and can't be edited. */
export function isCustomMcp(server: McpServer): boolean {
  return !server.builtIn && Boolean(server.orgId);
}

/**
 * Who may edit a connector's definition. Mirrors the server rule exactly
 * (`routes/servers.ts`: custom connectors only, by their author or an org admin) —
 * anything looser just turns into a 403 the user cannot act on.
 */
export function canEditMcpDefinition(
  server: McpServer,
  userId: string | undefined,
  isOrgAdmin: boolean,
): boolean {
  if (!userId || !isCustomMcp(server)) return false;
  if (isOrgAdmin) return true;
  return mcpConnectorMeta(server).ownerUserId === userId;
}

/** Every edit to a custom connector stops it until an org admin approves the new definition. */
export function mcpEditNeedsReview(server: McpServer): boolean {
  return isCustomMcp(server);
}

export const MCP_EDIT_SAVED_NOTICE = 'Saved — it runs again once an org admin approves it';

export interface McpDefinitionPatch {
  name: string;
  description?: string;
  url?: string;
}

/**
 * Submit a definition change. The connector is identified by `type`, matching
 * the server's own upsert-by-type behaviour. The definition is sent whole:
 * what `patch` doesn't change goes back as it is. An admin changing another person's connector
 * approves it with their passkey.
 */
export function updateMcpDefinition(
  userId: string,
  server: McpServer,
  patch: McpDefinitionPatch,
): Promise<McpServer> {
  const url = patch.url !== undefined && patch.url !== server.url ? patch.url : undefined;
  return clawAdminRequest<McpServer>(
    userId,
    {
      role: 'org-admin',
      action: 'mcp-connector-edit',
      target: server.type,
      words: `change the connector ${server.name} (${server.type})`,
    },
    '/servers',
    {
      method: 'POST',
      body: JSON.stringify({
        type: server.type,
        transport: server.transport,
        name: patch.name,
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        url: url ?? server.url,
        ...(server.httpConfigTemplate
          ? {
              httpConfigTemplate: {
                ...server.httpConfigTemplate,
                ...(url !== undefined ? { url } : {}),
              },
            }
          : {}),
      }),
    },
  );
}

export interface McpConnectorDraft {
  name: string;
  type: string;
  url: string;
  description?: string;
  headers: readonly { name: string; secret: boolean }[];
  healthTool?: string;
  writeTools?: readonly string[];
}

/** `api.example.com/mcp` -> `https://api.example.com/mcp`. */
export function normalizeMcpUrl(raw: string): string {
  const url = raw.trim();
  return url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? `https://${url}` : url;
}

export function mcpTypeFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Create a personal HTTP connector. Each header becomes a credential field the
 * user fills on connect, referenced from the template as `{{field}}`. The server
 * upserts by `type`, so callers must rule out an existing type first.
 */
export function createMcpConnector(userId: string, draft: McpConnectorDraft): Promise<McpServer> {
  const fields = draft.headers.map(header => ({
    name: header.name.replace(
      /[^a-zA-Z0-9]+(.)?/g,
      (_m, c: string | undefined) => c?.toUpperCase() ?? '',
    ),
    label: header.name,
    type: header.secret ? 'password' : 'text',
    placeholder: '',
  }));
  return clawApiRequest<McpServer>('/servers', {
    method: 'POST',
    body: JSON.stringify({
      name: draft.name,
      type: draft.type,
      url: draft.url,
      transport: 'http',
      ...(draft.description ? { description: draft.description } : {}),
      credentialForm: { fields },
      httpConfigTemplate: {
        url: draft.url,
        headers: Object.fromEntries(
          draft.headers.map((header, i) => [header.name, `{{${fields[i]?.name ?? ''}}}`]),
        ),
      },
      ...(draft.healthTool ? { healthcheckSpec: { name: draft.healthTool, params: {} } } : {}),
      ...(draft.writeTools?.length
        ? { writeToolPolicy: { mode: 'allowlist', tools: draft.writeTools } }
        : {}),
    }),
    userId,
  });
}

/**
 * Its owner or an org admin; the server removes the definition and its connections. An admin
 * deleting another person's approves it with their passkey.
 */
export async function deleteMcpServer(
  userId: string,
  server: { id: string; type: string; name: string },
): Promise<void> {
  await clawAdminRequest(
    userId,
    {
      role: 'org-admin',
      action: 'mcp-connector-delete',
      target: server.type,
      words: `delete the connector ${server.name} (${server.type})`,
    },
    `/servers/${encodeURIComponent(server.id)}`,
    { method: 'DELETE' },
  );
}

/** Author-only; flips `publishStatus` to pending for the Admin -> Requests queue. */
export function requestMcpPublish(userId: string, serverId: string): Promise<McpServer> {
  return clawApiRequest<McpServer>(`/servers/${encodeURIComponent(serverId)}/request-publish`, {
    method: 'POST',
    userId,
  });
}
