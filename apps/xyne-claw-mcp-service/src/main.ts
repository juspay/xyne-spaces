/**
 * xyne-claw-mcp-service entrypoint. Exits when no caller public keys are set.
 *
 * Env:
 *   CLAW_MCP_PORT               listen port (default 3010)
 *   CLAW_DATA_PLANE_PUBLIC_KEYS {"<kid>": "<SPKI PEM>"} for caller xyne-claw-data-plane, the only one
 *   MCP_ALLOWED_CALLERS         optional comma list of accepted callers
 *   MCP_ALLOWED_HTTP_HOSTS      hosts http launches may reach, internal ones included
 *   MCP_HTTP_ONLY_LISTED        "true": http launches only to MCP_ALLOWED_HTTP_HOSTS
 *   REDIS_HOST / REDIS_PORT / REDIS_USERNAME / REDIS_PASSWORD / REDIS_TLS
 *                               what the pods share (shared-state.ts); needed for more than one pod.
 *                               Its user needs only `~claw-mcp:* &claw-mcp:* +set +get +publish +subscribe
 *                               +unsubscribe +ping +info +client +select`
 *   REDIS_IAM_AUTH              "true": Valkey; log in with the pod's Google access token
 *                               as its service account (the server's ACL policy limits it to those keys),
 *                               over TLS checked against REDIS_TLS_CA (base64 PEM)
 *   MCP_MAX_SESSIONS            how many stdio MCP servers may run at once (default 32)
 *   LOG_LEVEL                   "debug" also logs that MCP servers write to stderr: the lengths, and known error codes
 *   MCP_NPM_DIR / MCP_PY_DIR    installed npm / Python MCP servers
 *   XYNE_CLAW_AUTH_URL          claw-auth, for the Spaces tools' attachment ingest relay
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
import { setUpReader } from "xyne-claw-shared/reader";
import { clawAuthUrl } from "xyne-claw-shared/tools/claw-auth-url";
import { AssertionVerifier, callerKeysFromEnv } from "./auth.js";
import { createMcpServiceApp } from "./app.js";
import { finishCalls, within } from "./finish-calls.js";
import { numberSetting } from "./number-setting.js";
import { poolCloseAll } from "./pool.js";
import { checkChildSandbox, readerSandboxFailure, sandboxedReader } from "./child-sandbox.js";
import { childBaseEnv } from "./child-env.js";
import { sharedStateFromEnv } from "./shared-state.js";
import { matchForLog } from "xyne-claw-shared/log-values";

const log = createLogger("mcp-service");

// Identify this process in structured logs (overridden by deployment env).
process.env["SERVICE_NAME"] ||= "xyne-claw-mcp-service";

const shared = sharedStateFromEnv();
const verifier = new AssertionVerifier(callerKeysFromEnv(), shared.claimOnce);
if (!verifier.configured) {
  log.error("[mcp-service] no caller public keys (CLAW_DATA_PLANE_PUBLIC_KEYS); refusing to start");
  process.exit(1);
}
log.info(`[mcp-service] accepting calls from: ${verifier.callerNames.join(", ")}`);

const clawAuthBase = clawAuthUrl();
/** As long as claw-auth's attachment ingest may take (routes/attachments.ts). */
const INGEST_RELAY_TIMEOUT_MS = 120_000;

/** A Spaces tool's host op, through claw-auth's relay with the host token claw-auth minted for this call. */
async function hostRelay<T>(op: string, body: unknown, timeoutMs: number): Promise<T> {
  const token = callEnv("XYNE_SPACES_HOST_TOKEN");
  if (!token) throw new Error("Attachment tools are not available here.");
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
  ingestAttachments: (attachments) => hostRelay("/attachments/ingest", { attachments }, INGEST_RELAY_TIMEOUT_MS),
});

const port = numberSetting("CLAW_MCP_PORT", 3010, 0);
// Every stdio MCP server runs in a bubblewrap sandbox: one must start here, or none could.
checkChildSandbox(childBaseEnv());
// So does each file and web page read here, without the network: where that can't start, they are refused.
const noReader = readerSandboxFailure();
if (noReader) log.error(`[mcp-service] files and web pages can't be read here, no sandbox for them starts: ${matchForLog(noReader, /No permissions to create new namespace|Creating new namespace failed|setting up uid map|mount proc|RTM_NEW(?:ADDR|LINK)|NETLINK_ROUTE|ENOENT|EACCES|ETIMEDOUT|exit (?:\d+|null)/)}`);
setUpReader({ sandbox: sandboxedReader, unavailable: noReader !== undefined });

const server = createMcpServiceApp(verifier, undefined, undefined, shared).listen(port, () => {
  log.info(`[mcp-service] listening on :${port}`);
});
// For receiving a request, not for answering it (a tool call can run for up to 10 minutes): as long
// as the data plane's assertion holds, 60 seconds and 30 of clock skew (auth.ts).
server.requestTimeout = 90_000;
server.headersTimeout = 65_000;
server.keepAliveTimeout = 61_000;

/** How long calls in progress may finish after SIGTERM, then how long the MCP servers may take to close: the pod has 60 s. */
const SHUTDOWN_GRACE_MS = 45_000;
const CLOSE_LIMIT_MS = 10_000;

let shuttingDown = false;
async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`[mcp-service] ${signal}: finishing calls, then closing sessions`);
  await finishCalls(server, SHUTDOWN_GRACE_MS);
  await within(poolCloseAll(), CLOSE_LIMIT_MS);
  shared.stop();
  process.exit(exitCode);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

process.on("uncaughtException", (err: Error) => {
  log.error("[mcp-service] uncaught exception, closing:", err);
  setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS + CLOSE_LIMIT_MS).unref();
  void shutdown("uncaughtException", 1);
});
process.on("unhandledRejection", (reason: unknown) => {
  log.error("[mcp-service] unhandled rejection:", reason);
});
