/**
 * The Claw session token: what names a signed-in user to claw-auth, in place of the Spaces
 * session cookie (Spaces claw/sessionToken.ts). Spaces signs it for claw-auth only. A browser
 * sends it in the cookie `xyne_claw_<workspace>_token`, which Spaces sets for claw-auth's path at
 * sign-in; the Spaces backend sends it in `x-xyne-claw-session` on its own calls for a user.
 *
 * claw-auth does not judge it: it hands it back to Spaces with its own service assertion, on
 * the routes Spaces opens to that pair. GET /api/auth/me answers who it names, with the session,
 * the user and the org member re-checked, so a logout ends it at once. No other Spaces route
 * takes it, so holding one does not make claw-auth the user.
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

/**
 * The request's Claw session token, or undefined: the header, else the cookie of the workspace
 * the request names (`x-workspace-id`, else the browser's `xyne_last_workspace`). The workspace
 * named only picks the cookie; whose token it is, Spaces says.
 */
export function clawSessionToken(req: { headers: IncomingHttpHeaders }): string | undefined {
  const header = req.headers[CLAW_SESSION_HEADER];
  if (typeof header === "string" && header.trim()) return header.trim();
  const cookie = req.headers.cookie;
  if (!cookie) return undefined;
  const asked = req.headers["x-workspace-id"];
  const workspaceId = (typeof asked === "string" && asked.trim()) || cookieValue(cookie, "xyne_last_workspace");
  return workspaceId ? cookieValue(cookie, `xyne_claw_${workspaceId}_token`) : undefined;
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
