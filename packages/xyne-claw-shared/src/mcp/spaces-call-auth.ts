export const PER_CALL_AUTH_SERVER_TYPES = new Set<string>(["xyne-spaces"]);

const META_KEY = "xyneSpacesAuth";

/** Spaces credentials sent in a tool call's `_meta`, applied by the Spaces server before the call. */
export function spacesCallAuthMeta(credentials: Record<string, unknown>): Record<string, unknown> | undefined {
  const agentToken = credentials["agentToken"];
  if (typeof agentToken === "string" && agentToken) {
    // The run's user (Spaces' Claw user door): only ever beside the agent token.
    const clawUserToken = credentials["clawUserToken"];
    return { [META_KEY]: { agentToken, ...(typeof clawUserToken === "string" && clawUserToken ? { clawUserToken } : {}) } };
  }
  const token = credentials["token"];
  if (typeof token !== "string" || !token) return undefined;
  const sessionId = credentials["sessionId"];
  return { [META_KEY]: { token, ...(typeof sessionId === "string" ? { sessionId } : {}) } };
}

export function applySpacesCallAuth(meta: unknown, env: NodeJS.ProcessEnv = process.env): void {
  if (!meta || typeof meta !== "object") return;
  const auth = (meta as Record<string, unknown>)[META_KEY];
  if (!auth || typeof auth !== "object") return;
  const { agentToken, clawUserToken, token, sessionId } = auth as { agentToken?: unknown; clawUserToken?: unknown; token?: unknown; sessionId?: unknown };
  if (typeof agentToken === "string" && agentToken) env["XYNE_SPACES_AGENT_TOKEN"] = agentToken;
  // Always set: a long-lived server must never keep an earlier call's user.
  env["XYNE_SPACES_CLAW_USER_TOKEN"] = typeof agentToken === "string" && agentToken && typeof clawUserToken === "string" ? clawUserToken : "";
  if (typeof token === "string" && token) env["XYNE_SPACES_TOKEN"] = token;
  if (typeof sessionId === "string") env["XYNE_SPACES_SESSION_ID"] = sessionId;
}
