import type { ToolExecutionContext } from "./types.js";
import { clawAuthUrl } from "./claw-auth-url.js";
import { serviceFetch } from "../mcp/outbound.js";

const SURFACE_TIMEOUT_MS = 20_000;

export interface SurfaceResult {
  ok?: boolean;
  content?: string;
  image?: { data: string; mimeType: string };
  unavailable?: boolean;
}

export type SurfaceOutcome = { result: SurfaceResult } | { error: string };

export async function requestSurfaceCall(
  toolName: string,
  params: Record<string, unknown>,
  context: ToolExecutionContext | undefined,
): Promise<SurfaceOutcome> {
  const userId = context?.meta?.["userId"] ?? "";
  if (!userId) {
    return { error: "Error: this run has no user, so there is no Xyne window to reach." };
  }
  try {
    const url = `${clawAuthUrl()}/claw/api/v1/internal/surface/call`;
    const res = await serviceFetch(clawAuthUrl(), url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(context?.serviceAuth?.("POST", url) ?? {}),
      },
      body: JSON.stringify({
        userId,
        sessionId: context?.sessionId ?? null,
        toolName,
        params,
      }),
      signal: AbortSignal.timeout(SURFACE_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { error: `Error: the Xyne app could not be reached (status ${res.status}).` };
    }
    const body = (await res.json()) as { data?: SurfaceResult };
    if (!body.data) return { error: "Error: the Xyne app returned nothing." };
    return { result: body.data };
  } catch (err) {
    return { error: `Error: reaching the Xyne app failed — ${err instanceof Error ? err.message : String(err)}` };
  }
}

const IMAGE_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export function surfaceResultText(result: SurfaceResult, toolName = "screenshot"): string {
  const image = result.image;
  if (image?.data && /^[A-Za-z0-9+/=]+$/.test(image.data)) {
    const ext = IMAGE_EXTENSIONS[image.mimeType] ?? "png";
    const text = result.content ?? "";
    return `[ATTACHMENT:${toolName}.${ext}:${image.mimeType}]\n${image.data}${text ? `\n${text}` : ""}`;
  }
  return result.content ?? "";
}

/** What the model is told when the user has no browser panel to act in. */
export const sandboxBrowserInstead = (slug: string): string =>
  `Error: the user has no Xyne AI browser panel open. If this run has a sandbox, use ${slug} for the browser in it.`;
