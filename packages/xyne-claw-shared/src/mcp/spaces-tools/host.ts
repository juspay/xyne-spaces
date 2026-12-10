/**
 * Optional host functions for the Spaces tools: a user's workspace and
 * signed headers for calls to the claw runtime. Unset by default, in which case
 * they report "not available".
 */
export interface McpServersHost {
  getWorkspaceIdForUser(userId: string, caller?: string, requestedWorkspaceId?: string): Promise<string | null>;
  /** Signed headers for a call to the claw runtime, or null when claw-auth can't sign. */
  runtimeAuthHeaders(method: string, url: string): Record<string, string> | null;
  /**
   * A canvas read or edit (claw-auth's canvasOp). Canvas content opens only in claw-auth, so
   * elsewhere this throws. A failure carries the HTTP `status` claw-auth would have answered.
   */
  canvas(op: "read" | "edit", body: Record<string, unknown>): Promise<unknown>;
  /**
   * A Spaces Claw user envelope of `{ jwt, iat, payload }`, sealed by Claw's data plane (the only
   * holder of Claw's key). Unset outside claw-auth: Spaces calls then keep the agent's own token.
   */
  sealClawUserEnvelope?: (jwt: string, payload?: unknown) => Promise<string>;
}

const NO_HOST: McpServersHost = {
  getWorkspaceIdForUser: async () => null,
  runtimeAuthHeaders: () => null,
  canvas: async () => {
    throw new Error("Canvas tools run only in claw-auth.");
  },
};

let current: McpServersHost = NO_HOST;

export function setMcpServersHost(host: McpServersHost | null): void {
  current = host ?? NO_HOST;
}

export function serversHost(): McpServersHost {
  return current;
}
