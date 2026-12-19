/**
 * xyne-claw-mcp-service entrypoint. Exits when no caller public keys are set.
 *
 * Env:
 *   CLAW_MCP_PORT               listen port (default 3010)
 *   CLAW_DATA_PLANE_PUBLIC_KEYS {"<kid>": "<SPKI PEM>"} for caller xyne-claw-data-plane (run tool calls)
 *   CLAW_SERVICE_PUBLIC_KEYS    {"<kid>": "<SPKI PEM>"} for caller xyne-claw-auth (listing, health, approved writes)
 *   MCP_ALLOWED_CALLERS         optional comma list of accepted callers
 *   MCP_ALLOWED_HTTP_HOSTS      hosts http launches may reach, internal ones included
 *   MCP_HTTP_ONLY_LISTED        "true": http launches only to MCP_ALLOWED_HTTP_HOSTS
 *   MCP_MAX_SESSIONS            optional cap on live sessions
 *   MCP_NPM_DIR / MCP_PY_DIR    installed npm / Python MCP servers
 *   MCP_CHILD_SANDBOX           "bwrap": each stdio MCP server in its own bubblewrap sandbox
 *                               (child-sandbox.ts); unset or "off": run directly
 *   MCP_BWRAP_PATH              the bwrap binary (default /usr/bin/bwrap)
 *   MCP_CHILD_TMPFS_MB          each sandboxed server's tmpfs size (default 256)
 *   XYNE_CLAW_AUTH_URL          claw-auth, for the Spaces tools' canvas and attachment ingest relay
 *                               (default http://localhost:3003)
 *   SPACES_BACKEND_URL          the only Spaces origin the Spaces tools call (this process only;
 *                               not passed to MCP servers)
 *   PUBLIC_SPACES_URL           public Spaces URL for links in Spaces tool output
 */
import { createLogger } from "xyne-claw-shared";
import { callEnv } from "xyne-claw-shared/mcp/call-env";
import { SPACES_HOST_RELAY_PATH, SPACES_HOST_TOKEN_HEADER } from "xyne-claw-shared/mcp/protocol";
import { configuredFetch } from "xyne-claw-shared/mcp/safe-fetch";
import { setMcpServersHost } from "xyne-claw-shared/mcp/spaces-tools/host";
import { clawAuthUrl } from "xyne-claw-shared/tools/claw-auth-url";
import { AssertionVerifier, callerKeysFromEnv } from "./auth.js";
import { createMcpServiceApp } from "./app.js";
import { poolCloseAll } from "./pool.js";
import { checkChildSandbox, childSandboxFromEnv } from "./child-sandbox.js";
import { childBaseEnv } from "./child-env.js";

const log = createLogger("mcp-service");

// Identify this process in structured logs (overridden by deployment env).
process.env["SERVICE_NAME"] ||= "xyne-claw-mcp-service";

const verifier = new AssertionVerifier(callerKeysFromEnv());
if (!verifier.configured) {
  log.error("[mcp-service] no caller public keys (CLAW_DATA_PLANE_PUBLIC_KEYS / CLAW_SERVICE_PUBLIC_KEYS); refusing to start");
  process.exit(1);
}
log.info(`[mcp-service] accepting calls from: ${verifier.callerNames.join(", ")}`);

const clawAuthBase = clawAuthUrl();
const CANVAS_RELAY_TIMEOUT_MS = 60_000;
/** As long as claw-auth's attachment ingest may take (routes/attachments.ts). */
const INGEST_RELAY_TIMEOUT_MS = 120_000;

/** A Spaces tool's host op, through claw-auth's relay with the host token claw-auth minted for this call. */
async function hostRelay<T>(op: string, body: unknown, timeoutMs: number): Promise<T> {
  const token = callEnv("XYNE_SPACES_HOST_TOKEN");
  if (!token) throw new Error("Canvas and attachment tools are not available here.");
  const url = `${clawAuthBase}${SPACES_HOST_RELAY_PATH}${op}`;
  const res = await configuredFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", [SPACES_HOST_TOKEN_HEADER]: token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  }, { origins: [clawAuthBase] });
  const data = (await res.json().catch(() => undefined)) as { error?: unknown } | undefined;
  if (!res.ok) throw Object.assign(new Error(typeof data?.error === "string" ? data.error : `claw-auth relay ${res.status}`), { status: res.status });
  if (data === undefined) throw new Error("claw-auth relay answered without JSON");
  return data as T;
}

setMcpServersHost({
  canvas: (op, body) => hostRelay(`/canvas/${op}`, body, CANVAS_RELAY_TIMEOUT_MS),
  ingestAttachments: (attachments) => hostRelay("/attachments/ingest", { attachments }, INGEST_RELAY_TIMEOUT_MS),
});

const port = Number(process.env["CLAW_MCP_PORT"] ?? 3010);
// MCP_CHILD_SANDBOX=bwrap: a sandbox must start here, or no MCP server could (child-sandbox.ts).
checkChildSandbox(childSandboxFromEnv(), childBaseEnv());

const server = createMcpServiceApp(verifier).listen(port, () => {
  log.info(`[mcp-service] listening on :${port}`);
});
// Tool calls can run for up to 10 minutes.
server.requestTimeout = 0;
server.headersTimeout = 65_000;
server.keepAliveTimeout = 61_000;

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`[mcp-service] ${signal}: closing sessions`);
  server.close();
  await poolCloseAll();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
