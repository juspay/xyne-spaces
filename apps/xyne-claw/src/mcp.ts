import { Type } from "@sinclair/typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Attachment } from "./agent.js";
import { judgeWebEgressOnly, type SealedJson } from "xyne-claw-shared";
import { WEBFETCH_SERVER_TYPE } from "xyne-claw-shared/mcp/webfetch-tools";
import { judgeWebEgressInRun } from "./xor-decide.js";
import { SERVER } from "./config.js";
import { dataPlaneResultText, TOOL_RESULT_INLINE_CAP_BYTES, TOOL_RESULT_PREVIEW_BYTES } from "./tool-output.js";
import { callTool, requireRun, sealArgsFor, ToolCallRefused, type ToolCallResult } from "./data-plane.js";
import { recordAutoCitations } from "./auto-citations.js";
import { currentToolCall } from "./tool-call-context.js";
import { currentSubagentMcpId } from "./subagent-mcp-context.js";
import { writeAttachmentToContext } from "./attachment-write.js";
import { readFile, realpath } from "node:fs/promises";
import { basename, resolve as resolvePath, isAbsolute, sep } from "node:path";
import crypto from "node:crypto";

import { createLogger } from "./logger.js";
const log = createLogger("mcp");

/**
 * Brain write tools run one at a time within a session. A model may ask for several in one
 * reply (two notes on the same person, two writes of the same page); run together, each reads
 * the same version and both save it, leaving two copies of the file. Run in turn, the second
 * sees the first's write and gets the usual "read it again" answer. Reads stay parallel.
 */
const BRAIN_WRITE_TOOLS = new Set([
  "spaces-brain-start-build",
  "spaces-brain-add-call",
  "spaces-brain-write-page",
  "spaces-brain-item-done",
  "spaces-brain-note-person",
  "spaces-brain-write-person",
  "spaces-brain-note-task",
  "spaces-brain-finish-build",
]);

/** The last brain write queued in each session. */
const brainWriteTail = new Map<string, Promise<unknown>>();

/** Run `call` after the session's earlier brain writes; any other tool runs at once. */
async function inTurn<T>(sessionId: string, tool: string, call: () => Promise<T>): Promise<T> {
  if (!BRAIN_WRITE_TOOLS.has(tool)) return call();
  const before = brainWriteTail.get(sessionId) ?? Promise.resolve();
  const mine = before.then(call, call);
  const tail = mine.catch(() => undefined);
  brainWriteTail.set(sessionId, tail);
  try {
    return await mine;
  } finally {
    if (brainWriteTail.get(sessionId) === tail) brainWriteTail.delete(sessionId);
  }
}

/**
 * `spaces-fetch-attachment`'s file (the data plane takes it out of the result): decode it
 * and hand it to the same `writeAttachmentToContext` helper the webhook flow uses — so
 * xlsx/pdf get the same auto-extraction (multi-sheet markdown / unpdf), text gets utf-8
 * decoded, images and unknown binaries are written as-is. The file sits in the workspace
 * for the sandbox, like any sandbox file.
 */
export async function persistAttachmentFile(
  workspaceDir: string,
  file: { fileName: string; mimeType: string; data: string },
): Promise<string> {
  const { fileName, mimeType } = file;
  try {
    const buf = Buffer.from(file.data, "base64");
    const { relPath, kind, byteSize } = await writeAttachmentToContext(
      workspaceDir,
      fileName,
      mimeType,
      buf,
    );
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    return [
      `Saved attachment as \`${basename(relPath)}\` (${kind}, ${byteSize} bytes) for the sandbox: copy it in with sandbox-copy-in, attachment "${basename(relPath)}".`,
      `Workspace file marker: {{file:${relPath}}}`,
      `Attachment metadata: ${JSON.stringify({ fileName, mimeType, sha256 })}`,
    ].join("\n");
  } catch (err) {
    return `Failed to persist attachment ${fileName}: ${err instanceof Error ? err.message : String(err)}`;
  }
}

// MCP and custom/sandbox tools share the same over-large-output handling —
// spill to a file under .context/ and hand the model a preview + path. See
// tool-output.ts for the implementation (promoteIfOversized).

interface McpToolInfo {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly selectionKey?: string;
  /** claw-auth says this tool cannot mutate — see the propagation below. */
  readonly readOnly?: boolean;
}

interface McpServerTools {
  readonly serverType: string;
  readonly serverName: string;
  readonly displayName?: string;
  readonly tools: McpToolInfo[];
  readonly writeTools: readonly string[];
  readonly sourceSubagent?: { readonly id: string; readonly name: string };
}

interface AuthResponse<T> {
  readonly success: boolean;
  readonly data?: T;
  readonly error?: string;
}

export type { TrustedMcpToolBindings } from "xyne-claw-shared";
import type { TrustedMcpToolBindings } from "xyne-claw-shared";

export function schemaWithTrustedMcpBindings(
  inputSchema: Record<string, unknown>,
  bindings: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!bindings || Object.keys(bindings).length === 0) return inputSchema;
  const required = Array.isArray(inputSchema["required"])
    ? (inputSchema["required"] as unknown[]).filter(
        (value) => typeof value !== "string" || !(value in bindings),
      )
    : undefined;
  return required ? { ...inputSchema, required } : inputSchema;
}

export function applyTrustedMcpBindings(
  params: Record<string, unknown>,
  bindings: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return bindings ? { ...params, ...bindings } : params;
}

import type { DeploymentConnectorMatch, DeploymentSearchResult, DeploymentToolMatch, UnresolvedConfiguredServer } from "./tool-catalog.js";
import { clawAuthHeaders } from "./run-credentials.js";
import { internalFetch } from "./safe-fetch.js";

export class McpAuthServiceError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "McpAuthServiceError";
    this.status = status;
  }
}


async function authFetch<T>(
  path: string,
  sessionToken: string,
  init?: RequestInit,
): Promise<T> {
  return (await authFetchEnvelope<T>(path, sessionToken, init)).data;
}

/** Like authFetch, but keeps the envelope's sibling fields (e.g. the
 *  `unresolvedConfigured` list /mcp/tools returns beside `data`). */
async function authFetchEnvelope<T, Extra extends object = Record<string, unknown>>(
  path: string,
  sessionToken: string,
  init?: RequestInit,
): Promise<{ data: T } & Partial<Extra>> {
  const url = `${SERVER.authServiceUrl}${path}`;
  const res = await internalFetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionToken}`,
      ...clawAuthHeaders(init?.method ?? "GET", url, sessionToken),
      ...init?.headers,
    },
  });
  const body = (await res.json()) as AuthResponse<T> & Partial<Extra>;
  if (!body.success || body.data === undefined) {
    throw new McpAuthServiceError(body.error ?? `Auth service error: ${res.status}`, res.status);
  }
  return body as { data: T } & Partial<Extra>;
}

/** A group of MCP tools from one server, with write tool info preserved */
export interface McpToolGroup {
  serverType: string;
  serverName: string;
  tools: ToolDefinition[];
  writeTools: string[];
  /**
   * Present when claw-auth listed this server ONLY because a subagent
   * definition holds its credentials. Such a group belongs to that subagent's
   * palette; it must never fall through to the parent agent's direct tools.
   */
  sourceSubagent?: { id: string; name: string };
}

// ── Inbound file forwarding (INPUT counterpart of claw-auth file forwarding) ──
//
// Some MCP tools need an actual file as input (e.g. "upload this document").
// MCP tool calls carry only JSON params, so the agent references a file already
// present in the claw workspace via a `{{file:<relpath>}}` marker; for
// whitelisted servers we read that file, base64-encode it, and substitute it
// into the param BEFORE the call leaves claw. The base64 never enters the
// model's context — the model only ever emits the short marker.
//
// SECURITY: forwarding raw bytes to a remote MCP server can leak confidential
// workspace files, so it is gated by a server allowlist. Path resolution is
// confined to the session workspace (no absolute paths, no `..` traversal, no
// symlink escape) so the agent cannot exfiltrate host files (claw-auth secrets,
// /etc/*, or another session's data).
//
// Allowlist source: the CLAW_FILE_INPUT_FORWARDING_SERVERS env var (comma-
// separated serverTypes). Mirrors claw-auth's FILE_FORWARDING_SERVERS pattern.
const FILE_INPUT_FORWARDING_SERVERS = new Set<string>(
  (process.env["CLAW_FILE_INPUT_FORWARDING_SERVERS"] ?? "github")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean),
);

function isFileInputForwardingServer(serverType: string): boolean {
  return FILE_INPUT_FORWARDING_SERVERS.has(serverType);
}

// Cap on a single forwarded file (base64 inflates ~33%; both the call body and
// the remote server must tolerate it). Configurable; defaults to 25 MiB.
const MAX_FORWARDED_FILE_BYTES = Number(
  process.env["CLAW_MAX_FORWARDED_FILE_BYTES"] ?? 25 * 1024 * 1024,
);

// Exact-match marker for a string param value: `{{file:<relpath>}}`.
const FILE_MARKER_RE = /^\{\{file:(.+)\}\}$/;

const FILE_INPUT_HINT =
  "\n\nFile input: to send a workspace file as a parameter value, set that " +
  "parameter to `{{file:<relative/path>}}` (e.g. `{{file:.context/report.pdf}}`). " +
  "The file's bytes are base64-encoded and forwarded in place of the marker. " +
  "Only files inside this session's workspace can be forwarded.";

/**
 * Read a workspace-relative file, refusing anything that resolves outside
 * `workspaceDir` (absolute paths, `..` traversal, or symlink escape).
 */
export async function readWorkspaceFile(workspaceDir: string, relPath: string): Promise<Buffer> {
  if (isAbsolute(relPath)) {
    throw new Error(`absolute paths are not allowed: ${relPath}`);
  }
  const base = await realpath(workspaceDir);
  const target = resolvePath(base, relPath);
  // realpath resolves symlinks and throws if the file is missing.
  const real = await realpath(target);
  if (real !== base && !real.startsWith(base + sep)) {
    throw new Error(`refusing to forward a file outside the workspace: ${relPath}`);
  }
  const buf = await readFile(real);
  if (buf.byteLength > MAX_FORWARDED_FILE_BYTES) {
    throw new Error(
      `file ${relPath} is ${buf.byteLength} bytes, exceeding the ${MAX_FORWARDED_FILE_BYTES}-byte forwarding limit`,
    );
  }
  return buf;
}

/**
 * Deep-scan tool params for `{{file:<relpath>}}` markers and replace each with
 * the base64 content of the referenced workspace file. Returns the rewritten
 * params and the list of forwarded relative paths (for logging).
 */
export async function injectForwardedFiles(
  params: Record<string, unknown>,
  workspaceDir: string,
): Promise<{ params: Record<string, unknown>; forwarded: string[] }> {
  const forwarded: string[] = [];
  async function walk(val: unknown): Promise<unknown> {
    if (typeof val === "string") {
      const m = FILE_MARKER_RE.exec(val.trim());
      if (!m) return val;
      const rel = m[1]!.trim();
      const buf = await readWorkspaceFile(workspaceDir, rel);
      forwarded.push(rel);
      return buf.toString("base64");
    }
    if (Array.isArray(val)) {
      const out: unknown[] = [];
      for (const item of val) out.push(await walk(item));
      return out;
    }
    if (val && typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = await walk(v);
      return out;
    }
    return val;
  }
  const rewritten = (await walk(params)) as Record<string, unknown>;
  return { params: rewritten, forwarded };
}

export const CLAW_USER_HEADER = "x-claw-user";

function clawUserHeaders(clawUserId: string | undefined): Record<string, string> {
  return clawUserId ? { [CLAW_USER_HEADER]: clawUserId } : {};
}

/** For the model to pass on: someone else's connection no org admin granted this agent. */
const NOT_GRANTED = "This agent isn't allowed to use this connection yet (credential-not-granted). An org admin can allow it in Claw, under Access requests.";

function isCredentialRejection(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * Search the deployment-wide tool catalog through claw-auth.
 *
 * Session-scoped: org comes from the run, not an argument, so a call cannot
 * widen its own scope. Errors degrade `scope:"claw"` to a message rather than
 * failing the turn.
 */
export async function searchDeploymentTools(
  sessionId: string,
  sessionToken: string,
  params: { query: string; integration?: string; maxRisk?: string; limit: number },
  clawUserId?: string,
): Promise<DeploymentSearchResult> {
  const qs = new URLSearchParams();
  if (params.query) qs.set("q", params.query);
  if (params.integration) qs.set("integrations", params.integration);
  if (params.maxRisk) qs.set("maxRisk", params.maxRisk);
  qs.set("limit", String(params.limit));

  const { matches, connectors } = await authFetch<{
    mode: string;
    matches: DeploymentToolMatch[];
    connectors?: DeploymentConnectorMatch[];
  }>(
    `/claw/api/v1/sessions/${encodeURIComponent(sessionId)}/mcp/tools/search?${qs.toString()}`,
    sessionToken,
    { headers: clawUserHeaders(clawUserId) },
  );
  return { matches: matches ?? [], connectors: connectors ?? [] };
}

export async function loadMcpToolsForUser(
  sessionId: string,
  sessionToken: string,
  workspaceDir: string,
  toolPermissions?: Record<string, string>,
  agentSlug?: string,
  // Base dir for over-large tool-result offload. Defaults to the ephemeral
  // workspace, but callers with a conversation should pass the persistent
  // session dir (toolOutputBaseDir) so spilled files survive resume + are
  // reachable by the read/grep tools and the sandbox on later turns. Binary
  // attachments still land in workspaceDir (they're inputs for this run).
  toolOutputDir: string = workspaceDir,
  // Streaming sink for files forwarded from MCP tools (FILE_FORWARDING_TOOLS in
  // claw-auth). Same callback custom-tools uses → pushes to the user mid-run.
  onAttachment?: (a: Attachment | SealedJson) => void,
  // Server-owned values injected after model argument generation. This keeps
  // execution identity stable across context compaction and prevents a model
  // from omitting or replacing trusted run bindings.
  trustedToolBindings?: TrustedMcpToolBindings,
  onConnectorBlocked?: (serverType: string, status: number) => void,
  subagentId?: string,
  clawUserId?: string,
): Promise<{
  groups: McpToolGroup[];
  /** Servers the agent's selection grants that did not resolve this run. */
  unresolvedConfigured: UnresolvedConfiguredServer[];
  cleanup: () => Promise<void>;
  getPendingActions: () => Array<Record<string, unknown>>;
  getAttachments: () => Array<Attachment | SealedJson>;
}> {
  const permissions = toolPermissions ?? {};
  const envelope = await authFetchEnvelope<McpServerTools[], { unresolvedConfigured: UnresolvedConfiguredServer[] }>(
    `/claw/api/v1/sessions/${encodeURIComponent(sessionId)}/mcp/tools`,
    sessionToken,
    { headers: clawUserHeaders(clawUserId) },
  );
  const servers = envelope.data;
  const unresolvedConfigured = Array.isArray(envelope.unresolvedConfigured) ? envelope.unresolvedConfigured : [];

  if (servers.length === 0) {
    return { groups: [], unresolvedConfigured, cleanup: async () => {}, getPendingActions: () => [], getAttachments: () => [] };
  }

  const pendingActions: Array<Record<string, unknown>> = [];
  const mcpAttachments: Array<Attachment | SealedJson> = [];
  const groups: McpToolGroup[] = [];

  for (const server of servers) {
    const tools: ToolDefinition[] = [];
    const displayName = server.displayName ?? server.serverName;

    for (const mcpTool of server.tools) {
      const toolKey = `${server.serverType}__${mcpTool.name}`;
      const permission = permissions[toolKey] ?? "allow";

      // Tool names must be LLM-API safe: only [a-zA-Z0-9_-] allowed.
      // Dots (e.g. from "Customer.io") cause models to truncate the name at
      // the last dot, breaking tool dispatch. Replace everything except
      // alphanumerics, underscores, and hyphens.
      const safeName = `${server.serverName}__${mcpTool.name}`.replace(/[^a-zA-Z0-9_\-]/g, "_");
      const acceptsFiles = isFileInputForwardingServer(server.serverType);
      const trustedBindings = trustedToolBindings?.[mcpTool.name];
      const parameters = schemaWithTrustedMcpBindings(mcpTool.inputSchema, trustedBindings);
      // What the model writes in free-text arguments is sealed at the data plane; `callTool`
      // fills it there. Not for file-forwarding servers: their `{{file:…}}` markers are
      // replaced here, before the call.
      if (!acceptsFiles) sealArgsFor(safeName, parameters);
      const baseDescription = mcpTool.description || `Tool ${mcpTool.name} from ${displayName}`;
      const definition: ToolDefinition & { selectionKey?: string; mcpToolName?: string; serverToolKey?: string; isWriteTool?: boolean } = {
        name: safeName,
        mcpToolName: mcpTool.name,
        serverToolKey: toolKey,
        // A declared read-only tool carries `isWriteTool: false` so the open
        // palette (routes/run.ts::admittedByOpenPalette) believes the
        // declaration instead of guessing risk from the name. The guess leans
        // write and reads "star" as a mutation, which silently kept
        // github-list-stargazers / -star-history / -stargazer-profiles out of
        // every read-palette run. Only `true` means write anywhere downstream,
        // so `false` narrows nothing that was previously wide.
        ...(mcpTool.readOnly === true ? { isWriteTool: false } : {}),
        label: `${displayName}/${mcpTool.name}`,
        ...(typeof mcpTool.selectionKey === "string" && mcpTool.selectionKey.length > 0
          ? { selectionKey: mcpTool.selectionKey }
          : {}),
        description:
          (acceptsFiles ? baseDescription + FILE_INPUT_HINT : baseDescription) +
          (trustedBindings
            ? ` Trusted SDLC fields (${Object.keys(trustedBindings).join(", ")}) are bound by the server; do not supply them.`
            : ""),
        parameters: Type.Unsafe(parameters),
        async execute(_toolCallId, params) {
          // For allowlisted servers, replace any `{{file:<relpath>}}` markers in
          // the params with the base64 content of the referenced workspace file
          // before the call leaves claw. The model never sees the bytes.
          let callParams = params as Record<string, unknown>;
          if (acceptsFiles) {
            try {
              const sub = await injectForwardedFiles(callParams, workspaceDir);
              callParams = sub.params;
              if (sub.forwarded.length > 0) {
                log.info(
                  `[mcp] forwarded ${sub.forwarded.length} workspace file(s) to ${server.serverType}: ${sub.forwarded.join(", ")}`,
                );
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              log.warn(`[mcp] file forwarding failed for ${server.serverType}/${mcpTool.name}: ${msg}`);
              return { content: [{ type: "text" as const, text: `File forwarding failed: ${msg}` }], details: {} };
            }
          }
          callParams = applyTrustedMcpBindings(callParams, trustedBindings);
          // Webfetch's URL is the model's argument, sealed: Jev judges it through the data plane,
          // which fills it. The patterns run where the URL is filled (the MCP service).
          if (server.serverType === WEBFETCH_SERVER_TYPE && typeof callParams["url"] === "string") {
            const refused = await judgeWebEgressOnly({ kind: "url", texts: [callParams["url"]], judge: judgeWebEgressInRun });
            if (refused) return { content: [{ type: "text" as const, text: `Error: ${refused}` }], details: {} };
          }
          // The call runs at the data plane (claw-auth takes /mcp/call only from there): the
          // result comes back as references, never as text.
          const run = requireRun();
          const subagent = subagentId ?? currentSubagentMcpId();
          let result: ToolCallResult;
          try {
            result = await inTurn(run.sessionId, mcpTool.name, () => callTool(run, {
              sessionToken,
              toolCallId: _toolCallId,
              call: {
                serverType: server.serverType,
                tool: mcpTool.name,
                params: callParams,
                permission,
                agentSlug,
                ...(subagent ? { subagentId: subagent } : {}),
              },
              cap: TOOL_RESULT_INLINE_CAP_BYTES,
              previewBytes: TOOL_RESULT_PREVIEW_BYTES,
              cite: run.autoCite === true,
              sift: currentToolCall()?.sift === true,
            }));
          } catch (err) {
            if (err instanceof ToolCallRefused) {
              if (isCredentialRejection(err.status)) onConnectorBlocked?.(server.serverType, err.status);
              throw new McpAuthServiceError(err.message === "credential-not-granted" ? NOT_GRANTED : err.message, err.status);
            }
            throw err;
          }

          if (result.pendingAction) {
            pendingActions.push(result.pendingAction);
          }

          // File forwarding: claw-auth lifted binary output (e.g. a generated
          // PDF report) into `attachments` for allowlisted tools. Each comes
          // sealed (the runtime never holds its bytes): collect them so run.ts
          // includes them in the run's final attachments, and stream each to
          // the user immediately via onAttachment; claw-auth opens them.
          if (result.attachments && result.attachments.length > 0) {
            for (const att of result.attachments) {
              mcpAttachments.push(att);
              try { onAttachment?.(att); } catch (err) {
                log.warn(`[mcp] onAttachment threw for ${mcpTool.name}:`, err instanceof Error ? err.message : err);
              }
            }
          }

          // Stash structured citations keyed by toolCallId so agent.ts can
          // attach them to the recorded ToolInvocation in tool_execution_end.
          if (result.citations && result.citations.length > 0) {
            const { recordCitations } = await import("./citations.js");
            recordCitations(_toolCallId, result.citations);
          }
          // Inline citation tokens the data plane added (autoToolCitations): one generic
          // citation per chunk, as auto-citations.ts records them.
          if (result.citeChunks) recordAutoCitations(_toolCallId, mcpTool.name, result.citeChunks);

          // Stash MCP debug metadata (currently the Vespa YQL from kb-search /
          // spaces-search), sealed. Same lifecycle as citations — recorded here on
          // tool return, lifted by takeDebug() in tool_execution_end so it
          // lands on the persisted ToolInvocation. Never enters tool content.
          if (result.debug) {
            const { recordDebug } = await import("./citations.js");
            recordDebug(_toolCallId, result.debug);
          }

          // spaces-fetch-attachment: the file goes to the workspace (.context/<file>) for the
          // sandbox; the model gets a short status line.
          const text = result.attachmentFile
            ? await persistAttachmentFile(workspaceDir, result.attachmentFile)
            : await dataPlaneResultText(toolOutputDir, server.serverType, mcpTool.name, result);
          return {
            content: [{ type: "text" as const, text }],
            details: {
              // The result's citation tokens, readable in the history (see sealToolResult).
              ...(result.clfTokens && result.clfTokens.length > 0 ? { clfTokens: result.clfTokens } : {}),
              // A queued write's text is claw-auth's own notice, not the connector's (sealToolEnd).
              ...(result.pendingAction ? { ownText: true } : {}),
            },
          };
        },
      };
      tools.push(definition);
    }

    groups.push({
      serverType: server.serverType,
      serverName: server.serverName,
      tools,
      writeTools: [...(server.writeTools ?? [])],
      ...(server.sourceSubagent ? { sourceSubagent: server.sourceSubagent } : {}),
    });
  }

  const totalTools = groups.reduce((sum, g) => sum + g.tools.length, 0);
  log.info(`[mcp] Loaded ${totalTools} tools in ${groups.length} groups for session ${sessionId}`);

  return { groups, unresolvedConfigured, cleanup: async () => {}, getPendingActions: () => pendingActions, getAttachments: () => mcpAttachments };
}
