/**
 * The Claw session token (Spaces auth/core/tokens/clawSessionToken.ts): what names a signed-in user to claw-auth.
 * A browser sends it in the cookie `xyne_claw_<workspace>_token`, the Spaces backend in
 * `x-xyne-claw-session`. claw-auth does not judge it: it hands it back to Spaces with its own
 * service assertion, and GET /api/auth/me answers who it names.
 */
import type { IncomingHttpHeaders } from "node:http";
import type { SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { CONFIG } from "../config.js";
import { serviceAuthHeaders } from "./service-assertion.js";

export const CLAW_SESSION_HEADER = "x-xyne-claw-session";
/** Where Spaces says who a Claw session token names. */
export const CLAW_SESSION_PATH = "/api/auth/me";

/** One cookie's value out of a `Cookie` header. */
function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || undefined;
  }
  return undefined;
}

/** The request's Claw session token: the header, else the cookie of the workspace the request names. */
export function clawSessionToken(req: { headers: IncomingHttpHeaders }): string | undefined {
  const header = req.headers[CLAW_SESSION_HEADER];
  if (typeof header === "string" && header.trim()) return header.trim();
  const cookie = req.headers.cookie;
  if (!cookie) return undefined;
  const asked = req.headers["x-workspace-id"];
  const workspaceId = (typeof asked === "string" && asked.trim()) || cookieValue(cookie, "xyne_last_workspace");
  return workspaceId ? cookieValue(cookie, `xyne_claw_${workspaceId}_token`) : undefined;
}

/** Spaces auth for calls claw-auth makes for the user who sent this request; undefined when it names none. */
export function requestSpacesAuth(req: { headers: IncomingHttpHeaders }): SpacesAuthContext | undefined {
  const token = clawSessionToken(req);
  // Set by requireAuth from the verified session; a client's own copy is stripped.
  const workspaceId = req.headers["x-spaces-workspace-id"];
  return token ? clawSessionSpacesAuth(token, typeof workspaceId === "string" ? workspaceId : undefined) : undefined;
}

/** Spaces auth for a call claw-auth makes for the user who sent `token`. */
export function clawSessionSpacesAuth(token: string, workspaceId?: string | null): SpacesAuthContext {
  return {
    clawSession: token,
    serviceSigner: (method, path) => serviceAuthHeaders("xyne-spaces", method, path),
    ...(workspaceId ? { workspaceId } : {}),
    baseUrl: CONFIG.spacesInternalUrl,
  };
}
