/**
 * The Spaces credentials a request carries, for calls a run makes to Spaces as
 * its user: the workspace token from the cookie (or a Bearer), the session id
 * and the workspace. `x-spaces-workspace-id` is trusted only because the auth
 * middleware sets it from the verified session and strips any client copy.
 */
import type { IncomingHttpHeaders } from "node:http";
import { createLogger } from "../logger.js";
import type { SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { getWorkspaceIdForUser } from "./spaces-db.js";

const log = createLogger("spaces-request-auth");

export async function spacesAuthFromHeaders(
  headers: IncomingHttpHeaders,
  userId?: string,
): Promise<SpacesAuthContext | undefined> {
  try {
    // Parse cookies — may be absent, header/Authorization fallbacks still apply.
    const cookieMap = new Map<string, string>();
    const cookies = headers.cookie;
    if (cookies) {
      for (const cookie of cookies.split(";")) {
        const [name, ...rest] = cookie.trim().split("=");
        if (name && rest.length > 0) {
          cookieMap.set(name, rest.join("="));
        }
      }
    }

    // Workspace id: VERIFIED x-spaces-workspace-id (requireAuth derived it
    // from the session's active workspace) → x-workspace-id header →
    // xyne_last_workspace cookie. The verified header must win: the others
    // are client-supplied conveniences.
    const verifiedWorkspaceHeader = headers["x-spaces-workspace-id"];
    const verifiedWorkspaceId =
      typeof verifiedWorkspaceHeader === "string" && verifiedWorkspaceHeader.trim()
        ? verifiedWorkspaceHeader.trim()
        : undefined;
    const workspaceHeader = headers["x-workspace-id"];
    const workspaceId =
      verifiedWorkspaceId ??
      (typeof workspaceHeader === "string" && workspaceHeader.trim()
        ? workspaceHeader.trim()
        : cookieMap.get("xyne_last_workspace"));

    // Token: workspace-scoped JWT → legacy google_access_token JWT → Authorization Bearer
    let token: string | undefined;
    if (workspaceId) {
      const wsToken = cookieMap.get(`xyne_ws_${workspaceId}_token`);
      if (wsToken && wsToken.split(".").length === 3) {
        token = wsToken;
      }
    }
    if (!token) {
      const legacy = cookieMap.get("google_access_token");
      if (legacy && legacy.split(".").length === 3) {
        token = legacy;
      }
    }
    if (!token) {
      const authHeader = headers.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7);
      }
    }

    // Session id: x-session-id header → xyne_session cookie → user_session_id cookie.
    // Spaces' authV2 sets `user_session_id`, not `xyne_session` — checking both
    // keeps legacy callers working while fixing the dominant miss.
    const sessionHeader = headers["x-session-id"];
    const sessionId =
      typeof sessionHeader === "string" && sessionHeader.trim()
        ? sessionHeader.trim()
        : (cookieMap.get("xyne_session") ?? cookieMap.get("user_session_id"));

    if (!token && !sessionId) return undefined;

    const spacesUserIdHeader = headers["x-spaces-user-id"];
    const spacesUserId = typeof spacesUserIdHeader === "string" && spacesUserIdHeader.trim()
      ? spacesUserIdHeader.trim()
      : userId;
    const effectiveWorkspaceId =
      workspaceId ??
      (spacesUserId ? await getWorkspaceIdForUser(spacesUserId, "require-auth").catch(() => null) : null) ??
      undefined;
    if (!workspaceId && effectiveWorkspaceId) {
      log.info(
        `[spaces-request-auth] resolved Spaces workspaceId=${effectiveWorkspaceId} from user row for userId=${userId ?? "unknown"}`,
      );
    }

    return {
      ...(token ? { token } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
    };
  } catch (err) {
    log.warn("[spaces-request-auth] Failed to resolve Spaces auth from request:", err);
    return undefined;
  }
}
