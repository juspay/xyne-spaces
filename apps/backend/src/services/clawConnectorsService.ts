// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// import { serviceAuthHeaders } from '@/auth/core/s2s/serviceAssertion';
// /**
//  * Claw Connectors Service
//  *
//  * The Spaces half of `sdk.connectors`: relays an artifact app's connector calls
//  * to claw-auth's `/internal/app-connectors/*`, which resolves the VIEWER's own
//  * MCP connection and runs the tool server-side. The connector credential stays
//  * in claw-auth; only the tool's text output comes back.
//  *
//  * Authenticated with Spaces' signed service assertion (claw-auth's `requireSpacesService`) and the
//  * viewer in every body as Spaces knows them (`spacesUserId` + `workspaceId`): claw-auth resolves
//  * that to the viewer's Claw user, since only it holds the mapping. With
//  * no key configured nothing is sent: an unauthenticated request would only be
//  * refused upstream, and failing here names the actual cause.
//  *
//  * claw-auth reports failures as `{ success: false, code, error }`. The three
//  * codes an app can act on become typed errors that the SDK router maps onto its
//  * envelope; everything else is a plain Error and surfaces as `internal`.
//  */
// import { config } from '@/config/env';
//
// export interface Connector {
//   type: string;
//   name: string;
//   description: string | null;
//   auth: 'oauth' | 'credentials';
//   /** The viewer has a usable connection, personal or org. */
//   connected: boolean;
//   source: 'personal' | 'org' | null;
// }
//
// export interface ConnectorTool {
//   name: string;
//   description: string | null;
//   inputSchema: Record<string, unknown>;
//   write: boolean;
// }
//
// export type ConnectResult =
//   | { kind: 'oauth'; authUrl: string }
//   | { kind: 'manual'; settingsUrl: string | null };
//
// /** The viewer has no connection (personal or org) for this connector. */
// export class ConnectorNotConnectedError extends Error {
//   constructor(public readonly connector: string) {
//     super(`Connector "${connector}" is not connected for this user.`);
//     this.name = 'ConnectorNotConnectedError';
//   }
// }
//
// /** The tool writes; apps may only call read tools. */
// export class ConnectorWriteToolError extends Error {
//   constructor(
//     public readonly connector: string,
//     public readonly tool: string,
//   ) {
//     super(`"${tool}" on connector "${connector}" is a write tool; apps can only call read tools.`);
//     this.name = 'ConnectorWriteToolError';
//   }
// }
//
// /** Unknown, disabled, not visible to the viewer, or platform-internal. */
// export class ConnectorNotFoundError extends Error {
//   constructor(public readonly connector: string) {
//     super(`Connector "${connector}" not found.`);
//     this.name = 'ConnectorNotFoundError';
//   }
// }
//
// /** claw-auth throttled this user (today only /connect, which may register an OAuth client upstream). */
// export class ConnectorRateLimitedError extends Error {
//   constructor(message: string) {
//     super(message);
//     this.name = 'ConnectorRateLimitedError';
//   }
// }
//
// /** The tool is not one the connector advertises, or the input was refused. */
// export class ConnectorValidationError extends Error {
//   constructor(message: string) {
//     super(message);
//     this.name = 'ConnectorValidationError';
//   }
// }
//
// /** The viewer as Spaces knows them; claw-auth resolves this to their Claw user. */
// export interface ConnectorViewer {
//   spacesUserId: string;
//   /** The workspace the viewer's id belongs to (a Spaces user id is workspace-scoped). */
//   workspaceId?: string;
// }
//
// const SHORT_TIMEOUT_MS = 15_000;
// /** A tool call runs a real upstream query; give it room. */
// const CALL_TIMEOUT_MS = 60_000;
//
// type Op = 'list' | 'tools' | 'call' | 'connect';
//
// interface ClawEnvelope<T> {
//   success?: boolean;
//   data?: T;
//   code?: string;
//   error?: string;
// }
//
// async function post<T>(
//   op: Op,
//   body: Record<string, unknown>,
//   timeoutMs: number,
//   connector?: string,
//   tool?: string,
// ): Promise<T> {
//   const base = config.xyneClaw.authUrl.replace(/\/+$/, '');
//   const url = `${base}/claw/api/v1/internal/app-connectors/${op}`;
//   const res = await fetch(url, {
//     method: 'POST',
//     headers: { ...serviceAuthHeaders('xyne-claw-auth', 'POST', url), 'content-type': 'application/json' },
//     body: JSON.stringify(body),
//     signal: AbortSignal.timeout(timeoutMs),
//   });
//
//   const text = await res.text().catch(() => '');
//   let json: ClawEnvelope<T> | undefined;
//   try {
//     json = text ? (JSON.parse(text) as ClawEnvelope<T>) : undefined;
//   } catch {
//     json = undefined;
//   }
//
//   if (!res.ok || json?.success !== true) {
//     // Branch on claw-auth's `code`, not the bare status: a 404 from a claw-auth
//     // that predates this route must not read as "connector not found".
//     const code = json?.code;
//     if (connector && res.status === 409 && code === 'not_connected') {
//       throw new ConnectorNotConnectedError(connector);
//     }
//     if (connector && tool && res.status === 403 && code === 'write_tool') {
//       throw new ConnectorWriteToolError(connector, tool);
//     }
//     if (connector && res.status === 404 && code === 'not_found') {
//       throw new ConnectorNotFoundError(connector);
//     }
//     if (res.status === 429 && code === 'rate_limited') {
//       throw new ConnectorRateLimitedError(json?.error ?? 'Too many requests. Try again shortly.');
//     }
//     if (res.status === 400 && code === 'validation_failed' && json?.error) {
//       throw new ConnectorValidationError(json.error);
//     }
//     throw new Error(
//       `[ClawConnectorsService] ${op}: HTTP ${res.status} — ${(json?.error ?? text).slice(0, 300)}`,
//     );
//   }
//   if (json.data === undefined) {
//     throw new Error(`[ClawConnectorsService] ${op}: response carried no data`);
//   }
//   return json.data;
// }
//
// /** Every connector the viewer can see, with whether they can use it yet. */
// export async function listConnectors(viewer: ConnectorViewer): Promise<Connector[]> {
//   const data = await post<{ connectors: Connector[] }>('list', { ...viewer }, SHORT_TIMEOUT_MS);
//   return data.connectors;
// }
//
// /** The tools a connector exposes, as the viewer's connection sees them. */
// export async function listConnectorTools(viewer: ConnectorViewer, type: string): Promise<ConnectorTool[]> {
//   const data = await post<{ tools: ConnectorTool[] }>(
//     'tools',
//     { ...viewer, serverType: type },
//     SHORT_TIMEOUT_MS,
//     type,
//   );
//   return data.tools;
// }
//
// /** Run one read tool as the viewer; returns the tool's raw text output. */
// export async function callConnectorTool(
//   viewer: ConnectorViewer,
//   type: string,
//   tool: string,
//   args: Record<string, unknown> = {},
// ): Promise<{ content: string }> {
//   const data = await post<{ content: string }>(
//     'call',
//     { ...viewer, serverType: type, tool, params: args },
//     CALL_TIMEOUT_MS,
//     type,
//     tool,
//   );
//   return { content: data.content };
// }
//
// /**
//  * Start connecting a connector: an OAuth consent URL, or — for connectors set
//  * up with a credential form — the settings page to do it on. claw-auth does not
//  * know the dashboard's workspace-scoped URL, so `settingsUrl` is supplied by
//  * the caller and used whenever claw-auth returns none.
//  */
// export async function startConnectorConnect(
//   viewer: ConnectorViewer,
//   type: string,
//   opts: { returnTo?: string; settingsUrl?: string | null } = {},
// ): Promise<ConnectResult> {
//   const result = await post<ConnectResult>(
//     'connect',
//     { ...viewer, serverType: type, ...(opts.returnTo ? { returnTo: opts.returnTo } : {}) },
//     SHORT_TIMEOUT_MS,
//     type,
//   );
//   if (result.kind === 'manual') {
//     return { kind: 'manual', settingsUrl: result.settingsUrl ?? opts.settingsUrl ?? null };
//   }
//   return result;
// }
