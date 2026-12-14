import { createHmac } from "node:crypto";
import { derivePurposeKey, registerDecryptionFallback } from "./crypto.js";

const requiredEnv = (name: string): string => {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required env: ${name}`);
  return val;
};

interface EncryptionKeys {
  root: Buffer;
  data: Buffer;
  actionSigning: Buffer;
  sessionSigning: Buffer;
  oauthStateSigning: Buffer;
  legacySessionSigning: Buffer;
}

let derived: EncryptionKeys | undefined;

/**
 * The keys derived from ENCRYPTION_KEY, on first use, so importing this module needs no key
 * (the image build imports the MCP adapters to prewarm their servers). main.ts calls it at
 * boot, so a missing or malformed key still stops the service before it serves anything.
 */
export function encryptionKeys(): EncryptionKeys {
  if (derived) return derived;
  const root = Buffer.from(requiredEnv("ENCRYPTION_KEY"), "hex");
  if (root.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be exactly 32 bytes encoded as 64 hex characters");
  }
  const data = derivePurposeKey(root, "data-encryption/aes-256-gcm/v1");
  // Existing rows were encrypted directly with ENCRYPTION_KEY. New writes use
  // the derived data key; reads fall back to the legacy root during migration.
  registerDecryptionFallback(data, root);
  derived = {
    root,
    data,
    actionSigning: derivePurposeKey(root, "action-approval/hmac-sha256/v1"),
    sessionSigning: derivePurposeKey(root, "session-token/hmac-sha256/v1"),
    oauthStateSigning: derivePurposeKey(root, "oauth-state/hmac-sha256/v1"),
    legacySessionSigning: createHmac("sha256", root).update("xyne-claw-auth/session-token/v1").digest(),
  };
  return derived;
}

/** Parse a public-key map env var: JSON object {"<kid>": "<SPKI PEM>"}; invalid JSON yields no keys. */
export function parseDelegationPublicKeys(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [kid, pem] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof pem === "string" && pem.includes("BEGIN PUBLIC KEY")) out[kid] = pem.replace(/\\n/g, "\n");
    }
    return out;
  } catch {
    return {};
  }
}

export const CONFIG = {
  port: Number(process.env["AUTH_SERVICE_PORT"] ?? 3003),
  /**
   * Reverse proxies in front of this process, for `trust proxy`.
   *
   * Defaults to 1 for the single load balancer every deployed environment sits
   * behind. Harmless locally, where no X-Forwarded-For arrives and `req.ip`
   * stays the socket address. Raise it if another hop is added, and never set
   * it higher than the real count or clients can forge the header.
   */
  trustedProxyHops: Number(process.env["TRUSTED_PROXY_HOPS"] ?? 1),
  selfUrl: process.env["AUTH_SERVICE_URL"] ?? `http://localhost:${process.env["AUTH_SERVICE_PORT"] ?? 3003}`,
  // Cluster-internal URL used for service-to-service callbacks (claw → claw-auth)
  // and self-dispatch (claw-auth → its own /run). Setting this to the in-cluster
  // K8s service DNS keeps the high-volume /webhook/progress + /webhook/result
  // traffic off the public ingress (~100k+ progress events/day in prod).
  // Falls back to `selfUrl` so single-node / dev deployments keep working.
  internalUrl: process.env["AUTH_SERVICE_INTERNAL_URL"] ?? process.env["AUTH_SERVICE_URL"] ?? `http://localhost:${process.env["AUTH_SERVICE_PORT"] ?? 3003}`,
  get encryptionKey(): Buffer {
    return encryptionKeys().data;
  },
  get actionSigningKey(): Buffer {
    return encryptionKeys().actionSigning;
  },
  get sessionSigningKey(): Buffer {
    return encryptionKeys().sessionSigning;
  },
  get oauthStateSigningKey(): Buffer {
    return encryptionKeys().oauthStateSigning;
  },
  get legacyActionSigningKey(): Buffer {
    return encryptionKeys().root;
  },
  get legacySessionSigningKey(): Buffer {
    return encryptionKeys().legacySessionSigning;
  },
  get legacyOauthStateSigningKey(): Buffer {
    return encryptionKeys().root;
  },
  xyneClawUrl: process.env["XYNE_CLAW_URL"] ?? "http://localhost:3002",
  // Public base URL of the claw SPA, used for post-OAuth browser redirects.
  // Precedence: explicit FRONTEND_URL override; else in production the SPA is
  // served under /claw/ on the auth service's public host; in development it
  // runs on vite's own port. Always normalized to a trailing slash.
  frontendUrl: (() => {
    const configured = process.env["FRONTEND_URL"]
      ?? (process.env["NODE_ENV"] === "production"
        ? `${(process.env["AUTH_SERVICE_URL"] ?? "").replace(/\/+$/, "")}/claw/`
        : "http://localhost:5174/claw/");
    return configured.endsWith("/") ? configured : `${configured}/`;
  })(),
  /** Public keys that verify Spaces-signed delegation tokens (lib/spaces-delegation.ts). */
  spacesDelegationPublicKeys: parseDelegationPublicKeys(process.env["SPACES_DELEGATION_PUBLIC_KEYS"]),
  /**
   * claw-auth's own EC P-256 private key (PKCS#8 PEM) for service assertions to
   * Spaces (lib/spaces-agent-client.ts). Spaces holds only the public key
   * (CLAW_SERVICE_PUBLIC_KEYS there). Empty disables agent calls to Spaces.
   */
  clawServicePrivateKey: (process.env["CLAW_SERVICE_PRIVATE_KEY"] ?? "").replace(/\\n/g, "\n").trim(),
  clawServiceKeyId: process.env["CLAW_SERVICE_KEY_ID"] ?? "claw-1",
  /** Base URL of the MCP service, e.g. http://xyne-claw-mcp-service:3010. */
  clawMcpUrl: (process.env["CLAW_MCP_URL"] ?? "").trim().replace(/\/+$/, ""),
  // The xyne-claw runtime's public keys ({"<kid>": "<SPKI PEM>"}): verify its service assertions.
  clawRuntimePublicKeys: parseDelegationPublicKeys(process.env["CLAW_RUNTIME_PUBLIC_KEYS"]),
  // The data plane's public keys ({"<kid>": "<SPKI PEM>"}): it runs MCP tool calls (/mcp/call).
  clawDataPlanePublicKeys: parseDelegationPublicKeys(process.env["CLAW_DATA_PLANE_PUBLIC_KEYS"]),
  /**
   * xyne-claw-encryption base URL. When set, every run gets a scope token for it
   * (lib/encryption-scope-token.ts); unset, runs carry none and nothing is encrypted there.
   */
  clawEncryptionUrl: (process.env["CLAW_ENCRYPTION_URL"] ?? "").trim(),
  /**
   * xyne-claw data plane base URL (lib/data-plane.ts). Required: every run is started there,
   * its task, context and provider keys are sealed there, and claw gets references only.
   */
  clawDataPlaneUrl: (process.env["CLAW_DATA_PLANE_URL"] ?? "").trim().replace(/\/+$/, ""),
  /** Claw's data plane's Spaces transit lane (its key version there); MCP children's Spaces reads come back encrypted to it. */
  clawSpacesTransitVersion: /^\d{1,9}$/.exec((process.env["CLAW_SPACES_TRANSIT_VERSION"] ?? "").trim())?.[0] ?? "",
  /**
   * Platform LiteLLM keys (the "spaces" provider). claw-auth seals them per run for the data
   * plane; the runtime no longer holds them. The automation key serves automation and
   * scheduled runs and falls back to the main key (same names as xyne-claw's config).
   */
  litellmApiKey: (process.env["LITELLM_API_KEY"] ?? "").trim(),
  litellmAutomationApiKey: (process.env["LITELLM_AUTOMATION_API_KEY"] ?? "").trim() || (process.env["LITELLM_API_KEY"] ?? "").trim(),
  /**
   * The classifier endpoint (xyne-claw's xor.ts) and its key, sealed per run for the data
   * plane. Same names and fallbacks as xyne-claw's xorConfig; unset, the platform LiteLLM.
   */
  xorUrl: (process.env["XOR_URL"] || process.env["OUR_NORMAL_JEV_URL"] || process.env["OUR_JEV_URL"] || "").trim(),
  xorApiKey: (
    process.env["XOR_API_KEY"] || process.env["OUR_NORMAL_JEV_API_KEY"] || process.env["OUR_JEV_API_KEY"] || process.env["LITELLM_API_KEY"] || ""
  ).trim(),
  /**
   * EC P-256 private key (PKCS#8 PEM) that signs sandbox git scopes (routes/git-scope.ts).
   * Its own key, never the service-assertion key: the git-gateway holds only its public
   * half (openssl ec -in <key>.pem -pubout), in its git-gateway-scope-keys config. Empty: the route answers 503.
   */
  clawGitScopePrivateKey: (process.env["CLAW_GIT_SCOPE_PRIVATE_KEY"] ?? "").replace(/\\n/g, "\n").trim(),
  /** `kid` of the git-scope key; the gateway keys its public-key set by it. Empty: the route answers 503. */
  clawGitScopeKeyId: (process.env["CLAW_GIT_SCOPE_KEY_ID"] ?? "").trim(),
  /**
   * Claw agent (prisma.agent.id) that "import from Spaces" eval jobs act as, on
   * behalf of the importing user. It must be added to the workspace in Spaces;
   * the import route primes it from the user's cookie (2-hour window), or the
   * user gives it a stored delegation. Empty disables Spaces eval imports.
   */
  evalImportAgentId: (process.env["CLAW_EVAL_IMPORT_AGENT_ID"] ?? "").trim(),
  azureTtsEndpoint: (process.env["AZURE_TTS_ENDPOINT"] ?? "").replace(/\/+$/, ""),
  azureTtsApiKey: process.env["AZURE_TTS_API_KEY"] ?? "",
  azureTtsApiVersion: process.env["AZURE_TTS_API_VERSION"] ?? "",
  azureTtsDeployment: process.env["AZURE_TTS_DEPLOYMENT"] ?? "",
  azureTtsVoice: process.env["AZURE_TTS_VOICE"] || "shimmer",
  // Platform LiteLLM proxy base URL. Default endpoint the agent-level "litellm"
  // provider lists models from (and, at run time, the runtime falls back to
  // when a credential omits its own baseUrl). Owners bringing their own LiteLLM
  // key that lives on the platform proxy can leave the credential's baseUrl
  // blank and hit this. Trailing slashes stripped so `${base}/v1/models` joins
  // cleanly.
  // TODO(claw-enc): move to the claw encryption service
  // Accepted interim gap: LLM calls carrying decrypted canvas text leave via LiteLLM/squid, not the gateway.
  litellmBaseUrl: (process.env["LITELLM_BASE_URL"] ?? "").replace(/\/+$/, ""),
  /**
   * The deployment's ceiling on LLM endpoints (lib/llm-endpoints.ts); an org can only tighten it.
   * CLAW_CUSTOM_LLM_ENDPOINTS: "admin-approval" lets an org admin approve a custom base URL;
   * anything else (default) means only the built-in endpoints, and approved rows are ignored.
   * CLAW_ALLOWED_LLM_PROVIDERS: comma-separated (claude, codex, copilot, openrouter, litellm);
   * empty means every provider. "litellm" alone keeps every key and prompt on the platform gateway.
   */
  customLlmEndpoints: process.env["CLAW_CUSTOM_LLM_ENDPOINTS"]?.trim().toLowerCase() === "admin-approval" ? "admin-approval" as const : "off" as const,
  allowedLlmProviders: (process.env["CLAW_ALLOWED_LLM_PROVIDERS"] ?? "")
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean),
  /**
   * Outbound data checks on webfetch URLs (mcp/adapters/webfetch-guard.ts). PII and secret patterns always block.
   * WEBFETCH_PRIVATE_TERMS: comma-separated internal hostnames / code names that must not appear in a URL.
   * WEBFETCH_JEV_MODE: "block" (default), "log" (score only) or "off".
   */
  webfetchPrivateTerms: (process.env["WEBFETCH_PRIVATE_TERMS"] ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean),
  webfetchJevMode: ((): "block" | "log" | "off" => {
    const mode = process.env["WEBFETCH_JEV_MODE"]?.trim().toLowerCase();
    return mode === "log" || mode === "off" ? mode : "block";
  })(),
  webfetchJevTimeoutMs: Math.max(200, Number(process.env["WEBFETCH_JEV_TIMEOUT_MS"]) || 2_000),
  /**
   * Flip the claw → claw-auth transport from per-chunk HTTP POSTs to a single
   * SSE stream. When on, run-stream.ts opens an SSE connection to claw's
   * /internal/run and dispatches frames into the same pendingStreams /
   * agentRunRepository wiring the legacy /progress handler used; the SSE
   * response we write to the FRONTEND is byte-identical. Off → legacy POST
   * path, preserved as the rollback.
   *
   * Accepts: "1", "true", "on", "yes" (case-insensitive). Default OFF until
   * deployed callers can verify SSE locally.
   */
  clawSseTransport: ["1", "true", "on", "yes"].includes(
    (process.env["CLAW_SSE_TRANSPORT"] ?? "").trim().toLowerCase(),
  ),
  localHarnessEnabled: ["1", "true", "on", "yes"].includes(
    (process.env["LOCAL_HARNESS_ENABLED"] ?? "").trim().toLowerCase(),
  ),
  localHarnessDefaultAll: ["1", "true", "on", "yes"].includes(
    (process.env["LOCAL_HARNESS_DEFAULT_ALL"] ?? "").trim().toLowerCase(),
  ),
  localHarnessPollTimeoutMs: Number(process.env["LOCAL_HARNESS_POLL_TIMEOUT_MS"] ?? 25_000),
  localHarnessRunTimeoutMs: Number(process.env["LOCAL_HARNESS_RUN_TIMEOUT_MS"] ?? 900_000),
  /** How long a run-stream answer stays open after `done` waiting for its late
   *  follow-up suggestions (generated after the answer). 0 closes on `done`;
   *  the suggestions then only appear from conversation history. */
  followUpStreamHoldMs: Math.max(0, Number(process.env["FOLLOW_UP_STREAM_HOLD_MS"] ?? 30_000)),
  // Python agent (Azure STT behind /transcribe-audio). Same service the Spaces
  // voice input proxies to; empty disables voice-note transcription.
  pythonAgentUrl: (process.env["PYTHON_AGENT_URL"] ?? "").replace(/\/+$/, ""),
  spacesBackendUrl: process.env["SPACES_BACKEND_URL"] ?? "http://localhost:3001",
  // Cluster-internal Spaces URL — used for high-volume server-to-server API
  // calls (auth/me on every authenticated request, chat/postMessage on every
  // agent response, chat/agentProgress on every progress tick). Keeps the
  // public ingress out of the path. Falls back to spacesBackendUrl so dev /
  // single-node deploys keep working without setting two envs.
  spacesInternalUrl: process.env["SPACES_INTERNAL_URL"] ?? process.env["SPACES_BACKEND_URL"] ?? "http://localhost:3001",
  // Pinned role `claw`: `<version>:<64 hex P-256 scalar>` and Enc's PROXY_TRANSIT_SERVER_KEYS
  // public halves `<version>:<base64 point>,...`. No ENC_S2S_KEY: Enc knows claw-auth by its mesh identity.
  canvasClientKey: process.env["CLAW_CANVAS_CLIENT_KEY"] ?? "",
  encProxyServerKeys: process.env["ENC_PROXY_SERVER_KEYS"] ?? "",
  encryptionServiceUrl: (process.env["ENCRYPTION_SERVICE_URL"] ?? "").replace(/\/+$/, ""),
  // Public user-facing Spaces URL — used for citation links + ticket deep links
  // (anything a human will click). PUBLIC_SPACES_URL is the canonical env;
  // older deployments may still set SPACES_APP_URL / VITE_XYNE_BACKEND_URL /
  // SPACES_BACKEND_URL, so those remain in the fallback chain. No in-repo
  // default — every deployment sets one of these envs (dev points at localhost).
  spacesAppUrl: process.env["PUBLIC_SPACES_URL"]
    ?? process.env["SPACES_APP_URL"]
    ?? process.env["VITE_XYNE_BACKEND_URL"]
    ?? process.env["SPACES_BACKEND_URL"]
    ?? "",
  defaultAgentSlug: process.env["DEFAULT_AGENT_SLUG"] ?? "assistant",
  minCronIntervalMinutes: Number(process.env["MIN_CRON_INTERVAL_MINUTES"] ?? 30),
  // Daily Brief fan-out throttle. `concurrency` is the HARD cap on parallel brief
  // runs (= concurrent LLM sessions) since the worker awaits each run to
  // completion; keep it well under the provider's concurrency budget. The
  // optional rate limiter (`rateMax` per `rateDurationMs`, 0 = off) additionally
  // caps the START rate. The cron enqueues all opted-in users once/day at
  // HH:MM UTC (default 00:30 UTC = 6:00 AM IST).
  // Which agent EXECUTES the daily brief. Defaults to the existing "ask-ai" agent
  // (no dedicated seed needed); change globally to route briefs through a
  // different agent (e.g. a dedicated "daily-brief"). The brief's per-user config
  // + instructions are stored under the fixed logical "daily-brief" slug,
  // independent of this, so switching the executing agent never moves user data.
  dailyBriefAgentSlug: process.env["DAILY_BRIEF_AGENT_SLUG"] ?? "ask-ai",
  webhookHistoryWordLimit: Math.max(1, Number(process.env["WEBHOOK_HISTORY_WORD_LIMIT"] ?? 1500)),
  attachmentDownloadTimeoutMs: Math.max(1_000, Number(process.env["ATTACHMENT_DOWNLOAD_TIMEOUT_MS"] ?? 60_000)),
  runAttachmentRefs: process.env["XYNE_RUN_ATTACHMENT_REFS"] === "1",
  runQueueMaxAttempts: Math.max(1, Number(process.env["RUN_QUEUE_MAX_ATTEMPTS"] ?? 4)),
  dailyBriefConcurrency: Number(process.env["DAILY_BRIEF_CONCURRENCY"] ?? 8),
  // CLUSTER-GLOBAL cap on concurrent brief LLM runs (Redis semaphore), independent
  // of replica count — this, not per-worker concurrency, is the real provider-rate
  // guard for a mass fan-out. Set 0 to disable the global gate.
  dailyBriefGlobalConcurrency: Number(process.env["DAILY_BRIEF_GLOBAL_CONCURRENCY"] ?? 8),
  // How long a worker waits for a global slot before deferring the job (retry).
  dailyBriefSlotWaitMs: Number(process.env["DAILY_BRIEF_SLOT_WAIT_MS"] ?? 120_000),
  dailyBriefRateMax: Number(process.env["DAILY_BRIEF_RATE_MAX"] ?? 0),
  dailyBriefRateDurationMs: Number(process.env["DAILY_BRIEF_RATE_DURATION_MS"] ?? 1000),
  dailyBriefCronUtcHour: Number(process.env["DAILY_BRIEF_CRON_UTC_HOUR"] ?? 0),
  dailyBriefCronUtcMinute: Number(process.env["DAILY_BRIEF_CRON_UTC_MINUTE"] ?? 30),

  // Weekly usage-pattern sync. Same two-stage shape as the Daily Brief: a
  // leader-locked cron enqueues one job per ACTIVE agent, a bounded worker
  // drains them. Per-pod concurrency is small on purpose; the cluster-global
  // cap below is the one that actually bounds provider load across replicas.
  usagePatternConcurrency: Math.max(1, Number(process.env["USAGE_PATTERN_CONCURRENCY"] ?? 2)),
  usagePatternGlobalConcurrency: Number(process.env["USAGE_PATTERN_GLOBAL_CONCURRENCY"] ?? 3),
  // Long, because deferring is cheap here: a job that waits out the window is
  // retried on backoff and the week has room for that. It has to exceed how
  // long a slot is typically HELD, though, or a queue draining behind three
  // slow passes would burn its BullMQ attempts just waiting to start.
  usagePatternSlotWaitMs: Math.max(1_000, Number(process.env["USAGE_PATTERN_SLOT_WAIT_MS"] ?? 1_800_000)),
  // Lookback for the synthesis window. Long enough that a weekly pass sees a
  // corpus that can clear the aggregation thresholds.
  usagePatternWindowDays: Math.max(1, Number(process.env["USAGE_PATTERN_WINDOW_DAYS"] ?? 30)),
  // Shares USAGE_PATTERNS_MIN_RUNS with the threshold inside the synthesizer, so
  // the roster filter and the pass agree on what "too few runs" means.
  usagePatternMinRuns: Math.max(1, Number(process.env["USAGE_PATTERNS_MIN_RUNS"] ?? 3)),
  // Ceiling on one week's fan-out. Never reached by a normal roster; it is
  // the stop on a runaway (a fleet-wide scan across many orgs, or a threshold
  // mistyped low). What it drops is logged rather than silently truncated.
  usagePatternMaxPerWeek: Math.max(1, Number(process.env["USAGE_PATTERN_MAX_PER_WEEK"] ?? 500)),
  // UTC day-of-week (0 = Sunday) and time of the weekly slot. Monday 02:00 UTC
  // by default: early in the ISO week, so a pod that boots later in the week can
  // still catch up on it. Sunday would leave no room.
  usagePatternCronUtcDay: Number(process.env["USAGE_PATTERN_CRON_UTC_DAY"] ?? 1),
  usagePatternCronUtcHour: Number(process.env["USAGE_PATTERN_CRON_UTC_HOUR"] ?? 2),
  usagePatternCronUtcMinute: Number(process.env["USAGE_PATTERN_CRON_UTC_MINUTE"] ?? 0),
  // OTLP/HTTP metrics → the shared collector (same one the spaces backend and
  // dashboard export to). Set ENABLE_OTEL_METRICS=false where no collector runs.
  otelMetricsEnabled: (process.env["ENABLE_OTEL_METRICS"] ?? "true").trim().toLowerCase() !== "false",
  otelBaseUrl: (process.env["OTEL_BASE_URL"] ?? "http://localhost:4318").replace(/\/+$/, ""),
  otelServiceName: process.env["OTEL_SERVICE_NAME"] ?? "xyne-claw-auth",
  otelExportIntervalMs: Number(process.env["OTEL_EXPORT_INTERVAL_MS"] ?? 60_000),
  redisHost: process.env["REDIS_HOST"] ?? "localhost",
  redisPort: Number(process.env["REDIS_PORT"] ?? 6379),
  redisPassword: process.env["REDIS_PASSWORD"] || undefined,
  redisTls: process.env["REDIS_TLS"] === "true",
  // Fan out live run events (tool calls + progress labels) to v3 chat viewers
  // over Redis pub/sub + an SSE endpoint. ON by default; set
  // LIVE_TOOLCALLS_ENABLED=false to disable.
  liveToolCallsEnabled: process.env["LIVE_TOOLCALLS_ENABLED"] !== "false",
  chatTitleGenerationEnabled: process.env["CHAT_TITLE_GENERATION_ENABLED"] !== "false",
  runRecoveryMaxRetries: Number(process.env["RUN_RECOVERY_MAX_RETRIES"] ?? 3),
  // Must be > SESSION_LOCK_TTL_MS (15 min in xyne-claw) — when equal, a slow but
  // progressing run keeps refreshing its lock on every message_end while the
  // watchdog fires on the same cadence, so every recovery retry lands inside a
  // still-locked window and burns through maxRetries before the original run
  // releases (incident 2026-06-09 euler-doctor session dea1f67c).
  runRecoveryTimeoutMs: Number(process.env["RUN_RECOVERY_TIMEOUT_MS"] ?? 1_200_000),
  runRecoveryBackoffMs: Number(process.env["RUN_RECOVERY_BACKOFF_MS"] ?? 30000),
  /** Poll cadence for a WRITE sandbox to free up. The agent-sandbox operator
   *  keeps reconciling the (still-alive) SandboxClaim and the kata node pool may
   *  be scaling in, so a modest fixed delay re-dispatches until one binds. */
  sandboxRetryDelayMs: Number(process.env["SANDBOX_RETRY_DELAY_MS"] ?? 60_000),
  /** Hard cap on sandbox_unavailable deferrals (default ~15 x 60s = 15 min of
   *  waiting). Guards against a run parking forever if capacity never frees. */
  maxSandboxDeferrals: Number(process.env["MAX_SANDBOX_DEFERRALS"] ?? 15),
  gcsProjectId: process.env["GCS_PROJECT_ID"] ?? "",
  gcsBucketName: process.env["GCS_BUCKET_NAME"] ?? "xyne-claw-chat-attachments",
  fakeGcsHost: process.env["FAKE_GCS_HOST"] ?? "",
  // Object storage provider — 'gcs' (default) or 's3'; see @xyne/storage.
  // Env names match the Spaces backend (config/env.ts) and xyne-claw so one
  // set of envs configures all three apps.
  storageProvider: (process.env["STORAGE_PROVIDER"] === "s3" ? "s3" : "gcs") as "gcs" | "s3",
  s3Region: process.env["AWS_REGION"] ?? "ap-south-1",
  s3BucketName: process.env["S3_BUCKET_NAME"] ?? "xyne-claw-chat-attachments",
  s3Endpoint: process.env["S3_ENDPOINT"] ?? "",
  s3AccessKeyId: process.env["AWS_ACCESS_KEY_ID"] ?? "",
  s3SecretAccessKey: process.env["AWS_SECRET_ACCESS_KEY"] ?? "",
  isProduction: process.env["NODE_ENV"] === "production",
  /**
   * Bitbucket Server creds used by the admin dashboard to count PRs/commits
   * authored by the xyne-doctor bot identity (`john.doe@gmail.com`).
   *
   * All values are optional. If `BITBUCKET_DASHBOARD_TOKEN` is unset, the
   * dashboard endpoint returns `{ prsCreated: null, ..., reason: "bitbucket_token_missing" }`
   * and the UI shows a "Bitbucket not configured" empty state instead of erroring.
   *
   * Required permissions on the token: REPO_READ on the configured project/repo.
   * No write/admin scopes needed — this is a read-only analytics integration.
   */
  bitbucketDashboardUsername: process.env["BITBUCKET_DASHBOARD_USERNAME"] ?? "",
  bitbucketDashboardToken: process.env["BITBUCKET_DASHBOARD_TOKEN"] ?? "",
  bitbucketDashboardBaseUrl: (process.env["BITBUCKET_DASHBOARD_BASE_URL"] ?? "https://bitbucket.example.com").replace(/\/+$/, ""),
  bitbucketDashboardProjectKey: process.env["BITBUCKET_DASHBOARD_PROJECT_KEY"] ?? "XYNE",
  bitbucketDashboardRepoSlug: process.env["BITBUCKET_DASHBOARD_REPO_SLUG"] ?? "xyne-spaces",
  bitbucketDashboardAuthorEmail: process.env["BITBUCKET_DASHBOARD_AUTHOR_EMAIL"] ?? "john.doe@gmail.com",
  bitbucketDashboardAuthorUsername: process.env["BITBUCKET_DASHBOARD_AUTHOR_USERNAME"] ?? "xyne.spaces",
  bitbucketDashboardCacheTtlMs: Number(process.env["BITBUCKET_DASHBOARD_CACHE_TTL_MS"] ?? 15 * 60 * 1000),
  bitbucketDashboardBackgroundRefresh: process.env["BITBUCKET_DASHBOARD_BACKGROUND_REFRESH"] !== "false",
  /**
   * Direct Vespa search — bypasses the Spaces backend /api/vespaSearch entirely.
   * When enabled the spaces-search MCP tool builds and executes YQL against Vespa
   * directly from claw-auth without a backend round-trip.
   *
   * Required companion env vars:
   *   VESPA_QUERY_ENDPOINT  e.g. http://vespa:8081   (Vespa query port)
   *   VESPA_NAMESPACE       e.g. namespace            (matches Spaces backend)
   *   VESPA_CLUSTER         e.g. my_content           (matches Spaces backend)
   */
  directVespaSearch: ["1", "true", "on", "yes"].includes(
    (process.env["DIRECT_VESPA_SEARCH"] ?? "").trim().toLowerCase(),
  ),
  vespaQueryEndpoint: (process.env["VESPA_QUERY_ENDPOINT"] ?? "http://localhost:8081").replace(/\/+$/, ""),
  /**
   * Vespa FEED endpoint (document API). Separate from vespaQueryEndpoint
   * because Spaces splits them (VESPA_FEED_URL / VESPA_QUERY_URL) even though
   * they are usually the same container port. Used only by the
   * entity-extraction type write-back; defaults to the query endpoint.
   */
  vespaFeedEndpoint: (process.env["VESPA_FEED_ENDPOINT"] ?? process.env["VESPA_QUERY_ENDPOINT"] ?? "http://localhost:8080").replace(/\/+$/, ""),
  vespaNamespace: process.env["VESPA_NAMESPACE"] ?? "namespace",
  vespaCluster: process.env["VESPA_CLUSTER"] ?? "my_content",
  /**
   * Vespa CONFIG SERVER endpoint (port 19071, distinct from the query port
   * above) — used only to fetch each schema's deployed .sd text
   * (GET .../content/schemas/<schema>.sd) so rank-profile names can be read
   * live off the running deployment instead of hand-maintained in code (see
   * vespa-schema-profiles.ts). Defaults to VESPA_QUERY_ENDPOINT's host on
   * port 19071 — query and config server are normally the same pod.
   * Tenant/application/environment/region/instance default to "default",
   * matching this app's own deployed session scripts (reindex.sh) for a
   * plain single-node `vespa deploy`.
   */
  vespaConfigEndpoint: (() => {
    const explicit = process.env["VESPA_CONFIG_ENDPOINT"];
    if (explicit) return explicit.replace(/\/+$/, "");
    try {
      const u = new URL(process.env["VESPA_QUERY_ENDPOINT"] ?? "http://localhost:8081");
      u.port = "19071";
      return u.toString().replace(/\/+$/, "");
    } catch {
      return "http://localhost:19071";
    }
  })(),
  vespaConfigTenant: process.env["VESPA_CONFIG_TENANT"] ?? "default",
  vespaConfigApplication: process.env["VESPA_CONFIG_APPLICATION"] ?? "default",
  vespaConfigEnvironment: process.env["VESPA_CONFIG_ENVIRONMENT"] ?? "default",
  vespaConfigRegion: process.env["VESPA_CONFIG_REGION"] ?? "default",
  vespaConfigInstance: process.env["VESPA_CONFIG_INSTANCE"] ?? "default",
  /**
   * Pause (ms) the search-eval-run-worker inserts after each row's Vespa
   * query, in BOTH permission modes — a large sheet (hundreds/thousands of
   * rows) run at full QUERY_CONCURRENCY would otherwise hammer the Vespa
   * pod with sustained parallel query load. Default 500ms.
   */
  searchEvalQueryDelayMs: Number(process.env["SEARCH_EVAL_QUERY_DELAY_MS"] ?? 500),
  /**
   * EnterpriseRAG-Bench (Onyx) eval harness — targets a SEPARATE Vespa cluster
   * holding the benchmark corpus, never the prod-connected one above.
   *
   *   ONYX_EVAL_VESPA_ENDPOINT  benchmark Vespa query endpoint — used ONLY by
   *                             the harness's gold-material fetch by id
   *                             (§5.3 search); the agent-under-test NEVER
   *                             touches this — retrieval runs via spaces-search
   *                             (the prod code path).
   *   ONYX_EVAL_WORKSPACE_ID    workspaceId stamped on every benchmark doc —
   *                             used verbatim as the YQL `workspaceId contains`
   *                             filter for the gold fetch (Vespa only, is a
   *                             string literal there; no DB validates it).
   *   ONYX_EVAL_CLAW_TIMEOUT_MS the claw run timeout applied to the S2S call.
   *
   * The dispatch fires the SEEDED "onyx-ask-ai" agent row — slug hardcoded in
   * the worker; bench tool narrowing (onyx-bench-search only) is also
   * programmatic. Retrieval reaches the benchmark Vespa DIRECTLY
   * (CONFIG.onyxVespaEndpoint) from the tool child — no spaces backend in the
   * path.
   */
  onyxVespaEndpoint: (process.env["ONYX_EVAL_VESPA_ENDPOINT"] ?? "").replace(/\/+$/, ""),
  onyxWorkspaceId: process.env["ONYX_EVAL_WORKSPACE_ID"] ?? "",
  onyxEvalClawTimeoutMs: Number(process.env["ONYX_EVAL_CLAW_TIMEOUT_MS"] ?? 300_000),
  /**
   * Entity extraction — reads a channel's threads/tickets out of Vespa and
   * discovers the entity types the org talks about. The completions run on
   * xyne-claw (see services/entityExtraction/entityLlmClient.ts), so the model
   * name is configured on claw; only the read/fan-out limits live here.
   */
  entityExtraction: {
    /** Hard cap on threads read per channel. Bounds a run's cost and duration. */
    maxThreadsPerChannel: Number(process.env["ENTITY_EXTRACTION_MAX_THREADS"] ?? 400),
    /**
     * Parallel LLM calls in flight. A single extraction call takes 20-75s on
     * this endpoint, and the LiteLLM key's max_parallel_requests slots are
     * shared with live agent runs — raising this makes calls contend and time
     * out rather than finish faster.
     */
    concurrency: Number(process.env["ENTITY_EXTRACTION_CONCURRENCY"] ?? 2),
    /**
     * Org-level framing prepended to the type-discovery prompts, so the model
     * knows whose data it is reading. Fixes identity-relative errors like
     * listing the org itself as an external ORGANISATION, and sharpens ORG vs
     * MERCHANT.
     */
    orgContext:
      process.env["ENTITY_EXTRACTION_ORG_CONTEXT"] ??
      "The data belongs to Juspay, a payments orchestration company. Juspay routes and " +
        "processes online transactions for its merchant clients across many payment gateways, " +
        "payment methods, card networks and banks. MERCHANTS are Juspay customers who use it to " +
        "accept payments. Payment gateways/PSPs, card networks, banks and regulators such as NPCI " +
        "are external ecosystem entities. Juspay itself is the operator, NOT an external " +
        "organisation — never classify Juspay (or its own products/teams) as ORGANISATION.",
  },
  researchAgentBaseUrl: (
    process.env["RESEARCH_AGENT_BASE_URL"] ??
    "<research-agent-url>"
  ).replace(/\/+$/, ""),
  /** API key for Research Agent */
  researchAgentApiKey: process.env["RESEARCH_AGENT_API_KEY"] ?? "",
} as const;

// Prod safety gate: the claw-auth → session-MCP relay and the run callbacks
// authenticate to xyne-claw with claw-auth's signed service assertion. Without
// the signing key every relay/callback would fail closed at runtime; fail fast
// at boot instead.
if (CONFIG.localHarnessEnabled && CONFIG.isProduction && !CONFIG.clawServicePrivateKey) {
  throw new Error(
    "LOCAL_HARNESS_ENABLED=true in production requires CLAW_SERVICE_PRIVATE_KEY " +
    "(the local-harness MCP relay and run callbacks are signed with it).",
  );
}

// Grafana → error auto-fix pipeline (lives here — claw stays stateless; the
// queues + fix records ride this service's existing Redis).
export const ERROR_PIPELINE = {
  jwtSecret: process.env["ERROR_PIPELINE_JWT_SECRET"] ?? "",
  isRunnerPod: (process.env["ERROR_PIPELINE_RUNNER_POD"] ?? "false") === "true",
  itemTimeoutMs: 60 * 60 * 1000,
  maxAttempts: 3,
  dedupTtlSeconds: 2 * 24 * 60 * 60,
  maxStreamLen: 1000,
  runnerPollMs: 3000,
  agentSlug: process.env["ERROR_PIPELINE_AGENT_SLUG"] ?? "doctor-agent",
  // Identity the agent runs as; resolved from the agent row
  agentUserId: process.env["ERROR_PIPELINE_AGENT_USER_ID"] ?? "",
  agentTimeoutMs: 30 * 60 * 1000,
} as const;

export const CLAUDE_OAUTH = {
  clientId: process.env["CLAUDE_OAUTH_CLIENT_ID"] ?? "",
  authorizeUrl: process.env["CLAUDE_OAUTH_AUTHORIZE_URL"] ?? "",
  tokenUrl: process.env["CLAUDE_OAUTH_TOKEN_URL"] ?? "",
  redirectUri: process.env["CLAUDE_OAUTH_REDIRECT_URI"] ?? "",
  scopes: process.env["CLAUDE_OAUTH_SCOPES"] ?? "",
  pkcePrefix: process.env["CLAUDE_OAUTH_PKCE_PREFIX"] ?? "claude-pkce-user:",
} as const;

export const claudeOAuthConfigured = (): boolean =>
  Boolean(
    CLAUDE_OAUTH.clientId &&
      CLAUDE_OAUTH.authorizeUrl &&
      CLAUDE_OAUTH.tokenUrl &&
      CLAUDE_OAUTH.redirectUri,
  );
