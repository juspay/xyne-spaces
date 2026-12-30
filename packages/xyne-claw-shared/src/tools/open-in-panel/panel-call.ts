import type { ToolExecutionContext } from "../types.js";
import { clawAuthUrl } from "../claw-auth-url.js";
import { serviceFetch } from "../../mcp/outbound.js";

const PANEL_TIMEOUT_MS = 10_000;

export type PanelToolName = "open-in-panel" | "show-agent-threads" | "workspace-panel";

export interface PanelResult {
  ok?: boolean;
  content?: string;
  unavailable?: boolean;
}

export type PanelOutcome = { result: PanelResult } | { error: string };

export async function requestPanelCall(
  toolName: PanelToolName,
  params: Record<string, unknown>,
  context: ToolExecutionContext | undefined,
): Promise<PanelOutcome> {
  try {
    const url = `${clawAuthUrl()}/claw/api/v1/internal/panel/call`;
    const res = await serviceFetch(clawAuthUrl(), url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(context?.serviceAuth?.("POST", url) ?? {}),
      },
      body: JSON.stringify({ toolName, params }),
      signal: AbortSignal.timeout(PANEL_TIMEOUT_MS),
    });
    if (!res.ok) return { error: `Error: the workspace panel could not be reached (status ${res.status}).` };
    const body = (await res.json()) as { data?: PanelResult };
    if (!body.data) return { error: "Error: the workspace panel returned nothing." };
    return { result: body.data };
  } catch (err) {
    return { error: `Error: reaching the workspace panel failed — ${err instanceof Error ? err.message : String(err)}` };
  }
}
