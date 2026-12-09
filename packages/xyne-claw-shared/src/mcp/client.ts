/**
 * Client of the MCP service, as claw-auth uses it. The caller supplies signing and sending.
 * claw-auth lists and calls only with credentials it holds itself (`inline`: ones it issued, or
 * ones a person just typed and is connecting); a stored connection is opened only by the data
 * plane, which dispatches for it.
 */
import type { ShapedResult } from "./shape.js";
import {
  bodyHash,
  MCP_SERVICE_PATHS,
  MCP_SESSION_KEY_HEADER,
  type DispatchRequest,
  type EvictRequest,
  type ListResult,
  type ServiceResponse,
  type ToolDescriptor,
} from "./protocol.js";

export const SERVICE_ASSERTION_HEADER = "x-service-assertion";

/** A dispatched call's result, shaped by the service (shape.ts). */
export type McpCallResult = ShapedResult;

export interface McpServiceClient {
  /** The connection's tools (a dispatch with `action: "list"`). */
  listTools(req: DispatchRequest): Promise<ToolDescriptor[]>;
  /** One tool call, its result shaped by the service. */
  callTool(req: DispatchRequest): Promise<McpCallResult>;
  /** Best-effort; errors go to `onEvictError`. */
  evict(req: EvictRequest): Promise<void>;
  restart(serverType?: string): Promise<number>;
}

export interface McpServiceClientOptions {
  baseUrl: string;
  /** Service assertion for this request; `bh` must be the body hash given. */
  sign: (method: "POST", path: string, claims: { bh: string }) => string;
  /** Sends the request; the caller adds timeouts, redirect and size limits. */
  send: (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;
  onEvictError?: (err: unknown) => void;
}

/** A response the MCP service sent back as an error (not a transport failure). */
export class McpServiceError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "McpServiceError";
  }
}

export function createMcpServiceClient(opts: McpServiceClientOptions): McpServiceClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");

  async function post<T>(path: string, payload: unknown, sessionKey?: string): Promise<T> {
    const body = JSON.stringify(payload);
    const res = await opts.send(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [SERVICE_ASSERTION_HEADER]: opts.sign("POST", path, { bh: bodyHash(body) }),
        ...(sessionKey ? { [MCP_SESSION_KEY_HEADER]: sessionKey } : {}),
      },
      body,
    });
    let parsed: ServiceResponse<T>;
    try {
      parsed = (await res.json()) as ServiceResponse<T>;
    } catch {
      throw new McpServiceError(`xyne-claw-mcp returned HTTP ${res.status} without a JSON body`, "bad-response", res.status);
    }
    if (parsed.ok) return parsed.result;
    throw new McpServiceError(parsed.error, parsed.code, res.status);
  }

  return {
    listTools: async (req) => (await post<ListResult>(MCP_SERVICE_PATHS.dispatch, { ...req, action: "list" }, req.session.key)).tools,
    callTool: (req) => post<McpCallResult>(MCP_SERVICE_PATHS.dispatch, { ...req, action: "call" }, req.session.key),
    evict: async (req) => {
      // Errors go to onEvictError.
      await post(MCP_SERVICE_PATHS.evict, req).catch((err: unknown) => opts.onEvictError?.(err));
    },
    restart: async (serverType) => (await post<{ closed: number }>(MCP_SERVICE_PATHS.restart, serverType ? { serverType } : {})).closed,
  };
}
