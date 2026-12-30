import { createPrivateKey } from 'crypto';
import dotenv from 'dotenv';
import Joi from 'joi';

dotenv.config();

import { envDefaultOverrides } from '@/config/env-override';
import { getKmsSecrets } from '@/config/kmsSecrets';
import { parseInternalAppHostMap } from '@/utils/internalHostMap';

const envSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  SANDBOX_TEST_MODE: Joi.boolean().default(false),
  ORG_MEMBER_LIMIT: Joi.number().integer().min(1).allow(null).default(null),
  // Required in production so the allowlist can never be switched off by a missing or blank value.
  ALLOWED_EMAIL_DOMAINS: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().pattern(/[^,\s@]/).required(),
    otherwise: Joi.string().allow('').default(''),
  }),
  RESEARCH_AGENT_URL: Joi.string().default('http://localhost:8000'),
  // Python transcription agent (health server also exposes /embed-voice)
  PYTHON_AGENT_URL: Joi.string().default('http://localhost:8080'),
  NX_GRAPH_SERVER_URL: Joi.string().default('http://localhost:8001'),
  NX_GRAPH_SERVER_URLS: Joi.string().default(''),
  RESEARCH_AGENT_API_KEY: Joi.string().default(''),
  USE_MOCK_ANALYSIS: Joi.boolean().default(false),
  USE_MOCK_BUILD: Joi.boolean().default(false),
  PORT: Joi.number().default(3001),
  HOST: Joi.string().default('localhost'),
  CORS_ORIGIN: Joi.string().default('http://localhost:3000'),
  ALLOWED_MEDIA_ORIGINS: Joi.string().default(
    'http://localhost:5173/,xyne-spaces://./,xyne-spaces-dev://./,xyne-spaces-sandbox://./'
  ),
  RATE_LIMIT_WINDOW_MS: Joi.number().default(900000),
  RATE_LIMIT_MAX_REQUESTS: Joi.number().default(100),
  LOG_LEVEL: Joi.string().valid('error', 'warn', 'info', 'debug').default('info'),
  // Streams error-level logs to Fluent Bit's forward input (see docker/fluent-bit/).
  // Off by default so envs without a Fluent Bit endpoint (e.g. prod, until one
  // is provisioned there) don't try to connect anywhere.
  LOG_FLUENT_ENABLED: Joi.boolean().default(false),
  LOG_FLUENT_HOST: Joi.string().default('localhost'),
  LOG_FLUENT_PORT: Joi.number().default(24224),
  LOG_USER_SESSION_CHANGES: Joi.boolean().default(true),
  // The orchestrator process (ORCHESTRATOR_PORT) never connects to Postgres, so it runs without a database URL.
  DATABASE_URL: Joi.string().empty('').when('ORCHESTRATOR_PORT', { is: Joi.exist(), then: Joi.optional(), otherwise: Joi.required() }),
  DATABASE_READ_REPLICA_POOL_URL: Joi.string().optional().default(''),
  // Common DB (separate instance for cross-cutting shared state, e.g. entity sequences)
  COMMON_DATABASE_URL: Joi.string().allow('').default(''),
  COMMON_DATABASE_POOL_SIZE: Joi.number().default(2),
  COMMON_DATABASE_POOL_TIMEOUT_SECONDS: Joi.number().default(10),
  ENABLE_COMMON_DB_TICKET_SEQUENCE: Joi.boolean().default(false),
  // Digital Twin: the email of the Digital Twin app's bot user (unique per
  // workspace). USER_MENTIONED is delivered to THIS app at workspace scope (in
  // addition to the existing channel-scoped app delivery) so the twin fires for
  // @mentions in any channel it isn't a member of. Empty string disables the
  // extra twin delivery. Prod: digital-twin@app.xyne.ai.
  DIGITAL_TWIN_APP_EMAIL: Joi.string().allow('').default(''),
  GOOGLE_CLIENT_ID: Joi.string().allow('').default(''),
  GOOGLE_CLIENT_SECRET: Joi.string().allow('').default(''),
  // System email sender (Gmail API). Refresh token needs only the gmail.send scope.
  GOOGLE_REFRESH_TOKEN: Joi.string().allow('').default(''),
  GOOGLE_REFRESH_TOKEN_NEW: Joi.string().allow('').default(''),
  EMAIL_FROM: Joi.string().allow('').default(''),
  EMAIL_FROM_NAME: Joi.string().allow('').default('Xyne Spaces'),
  // Optional HTTP proxy for system email (e.g. http://proxy.internal:3128). Empty = direct.
  EMAIL_PROXY_URL: Joi.string().uri({ scheme: ['http'] }).allow('').default(''),
  // Signs the backend's own HS256 tokens (agent sessions, CSAT links, guests, flows, pending logins...),
  // never users' access tokens.
  JWT_SECRET: Joi.string().allow('').default(''),
  JWT_EXPIRATION_SECONDS: Joi.number().default(900), // 15 minutes; clients renew via /auth/refresh-session
  FORCE_LOGOUT_BEFORE: Joi.number().optional(), // Unix timestamp (seconds) - reject tokens issued before this time
  SESSION_EXPIRY_DAYS: Joi.number().default(180), // Session + refresh-cookie expiry in days (default 1 year); also drives the xyne_last_workspace pointer
  // File Storage Configuration
  STORAGE_PROVIDER: Joi.string().valid('gcs', 'local', 's3', 'azure').default('gcs'),
  // AWS S3 Configuration
  AWS_REGION: Joi.string().default('ap-south-1'),
  AWS_ACCESS_KEY_ID: Joi.string().allow('').default(''),
  AWS_SECRET_ACCESS_KEY: Joi.string().allow('').default(''),
  S3_BUCKET_NAME: Joi.string().allow('').default(''),
  S3_ENDPOINT: Joi.string().allow('').default(''), // for MinIO/LocalStack in dev
  // Azure Blob Storage Configuration (Workload Identity)
  AZURE_STORAGE_ACCOUNT: Joi.string().allow('').default(''),
  AZURE_STORAGE_CONTAINER: Joi.string().allow('').default(''),
  AZURE_STORAGE_ENDPOINT: Joi.string().allow('').default(''),
  AZURE_STORAGE_CONNECTION_STRING: Joi.string().allow('').default(''),
  AZURE_STORAGE_SAS_TOKEN: Joi.string().allow('').default(''),
  // Google Cloud Storage Configuration (Workload Identity)
  GCS_PROJECT_ID: Joi.string().allow('').default(''),
  GCS_BUCKET_NAME: Joi.string().allow('').default(''),
  MIGRATION_GCS_BUCKET: Joi.string().allow('').default(''),
  MIGRATION_ENC_KEYS: Joi.string().allow('').default('{}'),
  MIGRATION_ENC_ACTIVE: Joi.string().allow('').default(''),
  RUN_SLACK_MIGRATION_WORKERS: Joi.boolean().default(false),
  CONNECT_QUERY_ENABLED_CANVAS: Joi.boolean().default(false),
  MIGRATION_INGEST_CONCURRENCY: Joi.number().default(3),          // conversations one worker ingests in parallel; total in-flight = processes × this. RESTART-required (Bull binds concurrency at .process())
  MIGRATION_WORKER_PROCESSES: Joi.number().default(1),            // worker PROCESSES forked inside the pod (the real CPU-parallelism knob). RESTART-required; 1 = single process (no fork)
  MIGRATION_INGEST_CONTROL: Joi.boolean().default(false), // kill-switch: gates the start/stop-ingestion routes (and the dashboard button). Off = ingestion queue can't be toggled.
  MIGRATION_APP_CREATOR_EMAIL: Joi.string().allow('').default(''), // existing user's email to own bot/app rows created during migration (alert/webhook channels)
  GCS_CANVAS_BUCKET_NAME: Joi.string().allow('').default(''),
  GCS_CANVAS_VERSIONS_BUCKET_NAME: Joi.string().allow('').default(''),
  GCS_DOCS_BUCKET_NAME: Joi.string().allow('').default(''),
  GCS_MAX_FILE_SIZE_MB: Joi.number().default(1024),
  FAKE_GCS_HOST: Joi.string().allow('').default('localhost:4443'),
  TRANSCRIPTION_BUCKET_NAME: Joi.string().allow('').default(''),
  GCS_SESSION_RECORDING_BUCKET_NAME: Joi.string().default(''),
  ENABLE_EXTERNAL_SOURCE_REGISTRATION: Joi.boolean().default(true),
  ENABLE_SCHEDULED_MESSAGE_WORKER: Joi.boolean().default(false),
  ENABLE_STAGE_ETA_DEADLINE_WORKER: Joi.boolean().default(false),
  ENABLE_ETA_DEADLINE_WORKER: Joi.boolean().default(false),
  ENABLE_AUTOMATION_WORKER: Joi.boolean().default(false),
  AUTOMATION_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(10).default(1),
  ENABLE_DELAYED_MESSAGE_WORKER: Joi.boolean().default(false),
  ENABLE_EMAIL_FETCH_WORKER: Joi.boolean().default(false),
  // Gmail Pub/Sub streaming-pull subscriber. Runs only when this is set AND
  // GOOGLE_PUBSUB_DELIVERY_MODE=pull; set it on one worker role.
  ENABLE_GMAIL_PULL_WORKER: Joi.boolean().default(false),
  // Gmail poller. Runs only when this is set AND GOOGLE_PUBSUB_DELIVERY_MODE=poll.
  ENABLE_GMAIL_POLL_WORKER: Joi.boolean().default(false),
  ENABLE_CALENDAR_SYNC_WORKER: Joi.boolean().default(false),
  ENABLE_SOCIAL_MEDIA_SYNC_WORKER: Joi.boolean().default(false),
  // X activity streams (one per tenant X app, Redis-leased). Set on the worker role.
  ENABLE_X_STREAM_WORKER: Joi.boolean().default(false),
  // X (Twitter) endpoints — leave empty to use the public X endpoints (https://api.x.com /
  // https://x.com/i/oauth2/authorize). Override for proxies or alternative gateways.
  X_API_BASE: Joi.string().uri().allow('').default(''),
  X_AUTHORIZE_URL: Joi.string().uri().allow('').default(''),

  DESK_TICKET_DEBUG: Joi.boolean().default(false),
  ENABLE_EMAIL_CLASSIFICATION_WORKER: Joi.boolean().default(false),
  // One switch for the whole feature, read by both processes: the API gates
  // its producer on it, the worker gates its drain loop on it. A separate
  // worker flag only bought states that are a no-op or actively bad (enqueuing
  // with nothing draining), and idling the worker alone is a replicas:0
  // decision, not a config one. Toggling loses nothing — watermarks persist,
  // so the next enqueue replays everything above them.
  ENABLE_RADAR_EXECUTION: Joi.boolean().default(false),
  RADAR_PARSER_MODEL: Joi.string().default('open-fast-sa'),
  RADAR_PARSER_TIMEOUT_MS: Joi.number().integer().min(1000).max(300_000).default(30_000),
  RADAR_EXECUTION_LITELLM_API_KEY: Joi.string().allow('').default(''),
  // Kept as a knob deliberately: this is the hard ceiling on how much text can
  // enter one parse, so it is the emergency brake on parser spend.
  RADAR_MAX_WINDOW_MESSAGES: Joi.number().integer().min(1).max(200).default(60),
  RADAR_MAX_OPEN_ITEMS: Joi.number().integer().min(1).max(500).default(50),
  RADAR_CONTEXT_MESSAGES: Joi.number().integer().min(0).max(100).default(20),
  RADAR_DEBOUNCE_MS: Joi.number().integer().min(1_000).max(600_000).default(30_000),
  // Longer than a thread's. A DM has no threading convention, so once its gate
  // opens every message reaches the parser — the debounce is the only thing
  // bounding that, and one job per minute per active DM is the ceiling.
  RADAR_DM_DEBOUNCE_MS: Joi.number().integer().min(1_000).max(600_000).default(60_000),
  RADAR_MAX_CONSECUTIVE_FAILURES: Joi.number().integer().min(1).max(20).default(3),
  RADAR_MAX_MESSAGE_TEXT_CHARS: Joi.number().integer().min(100).max(20_000).default(5_000),
  RADAR_RATE_LIMIT_MAX_RETRIES: Joi.number().integer().min(0).max(3).default(3),
  RADAR_BOOTSTRAP_LOOKBACK_MINUTES: Joi.number().integer().min(1).max(10_080).default(120),
  RADAR_EXECUTION_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(50).default(1),
  RADAR_RUN_LOG_RETENTION_DAYS: Joi.number().integer().min(1).max(365).default(3),
  // Duplicate check on the parser's creates, scored by Jev (JEV_* below). Off
  // by default: it adds one Jev call per create on every window that has open
  // items.
  ENABLE_RADAR_DEDUP: Joi.boolean().default(false),
  RADAR_DEDUP_THRESHOLD: Joi.number().min(0.5).max(1).default(0.75),
  RADAR_DEDUP_TIMEOUT_MS: Joi.number().integer().min(500).max(60_000).default(5_000),
  ENABLE_TEAM_INTELLIGENCE_WORKER: Joi.boolean().default(false),
  TEAM_INTELLIGENCE_USER_JOB_CONCURRENCY: Joi.number().integer().min(1).default(2),
  TEAM_INTELLIGENCE_TEAM_JOB_CONCURRENCY: Joi.number().integer().min(1).default(2),
  TEAM_INTELLIGENCE_ORG_JOB_CONCURRENCY: Joi.number().integer().min(1).default(1),
  ENABLE_TAG_GENERATION_PIPELINE: Joi.boolean().default(false),
  TAG_GENERATION_CONCURRENCY: Joi.number().integer().min(1).max(20).default(1),
  TAG_GENERATION_LLM_TIMEOUT_MS: Joi.number().integer().min(1000).default(120000),
  ENABLE_STITCH_WORKER: Joi.boolean().default(false),
  // Compatible (H.264 SDR) video renditions. Consumer only runs where this is true (needs ffmpeg).
  ENABLE_VIDEO_RENDITION_WORKER: Joi.boolean().default(false),
  // Serve /stream?variant=compat (else the API answers 404 for the variant and clients keep the original).
  VIDEO_RENDITION_ENABLED: Joi.boolean().default(false),
  // Also enqueue a rendition job for every uploaded video (otherwise only on first compat request).
  VIDEO_RENDITION_ON_UPLOAD: Joi.boolean().default(false),
  ENABLE_CALL_TRANSCRIPTION_WORKER: Joi.boolean().default(false),
  ENABLE_PROACTIVITY_WORKER: Joi.boolean().default(false),
  XYNE_CLAW_AUTH_INTERNAL_URL: Joi.string().uri().allow('').default(''),
  AI_PROVISIONING_REQUEST_TIMEOUT_MS: Joi.number().integer().min(1000).default(30000),
  BACKEND_URL: Joi.string().default('http://localhost:3001'),
  SLACK_BOT_TOKEN: Joi.string().allow('').default(''),
  SLACK_FRONTEND_URL: Joi.string().allow('').default('http://localhost:5173'),
  FRONTEND_URL: Joi.string().default('http://localhost:5173'),
  FOLLOW_HEADER_REDIRECTION: Joi.boolean().default(true),
  TRUSTED_ORIGINAL_HOST_DOMAINS: Joi.string().default(''),
  INTERNAL_APP_HOSTS: Joi.string().allow('').default(''),
  ORG_EMAIL_DOMAIN: Joi.string().allow('').default(''),
  GOOGLE_AUTH_REDIRECT_URI: Joi.string().uri().allow('').default(''),
  MICROSOFT_AUTH_REDIRECT_URI: Joi.string().uri().allow('').default(''),
  EXTERNAL_CALL_INVITE_BASE_URL: Joi.string().default('http://localhost:5174/external'),
  META_APP_ID: Joi.string().allow('').default(''), // Meta (Facebook/Instagram) App ID
  META_APP_SECRET: Joi.string().allow('').default(''), // Meta App Secret for webhook HMAC verification
  META_WEBHOOK_VERIFY_TOKEN: Joi.string().allow('').default(''), // Meta webhook hub.verify_token
  META_IG_APP_ID: Joi.string().allow('').default(''), // Instagram App ID (for Instagram Login OAuth)
  META_IG_APP_SECRET: Joi.string().allow('').default(''), // Instagram App Secret (for Instagram Login OAuth)
  META_IG_REDIRECT_URI: Joi.string().allow('').default(''), // Override redirect URI for Instagram OAuth (e.g. ngrok URL in local dev)
  ENABLE_INSTAGRAM_REFRESH_WORKER: Joi.boolean().default(false),
  SLACK_SIGNING_SECRET: Joi.string().allow('').default(''), // Slack signing secret for request verification
  SLACK_MIGRATION_APPROVALS: Joi.string().allow('').default(''), // Comma-separated list of approved Slack user IDs
  SLACK_IGNORED_BOT_IDS: Joi.string().allow('').default(''), // Comma-separated list of bot IDs to exclude from migration
  SLACK_MIGRATION_FINAL_MESSAGE: Joi.string().allow('').default(''), // Custom message appended to the final migration notification
  SLACK_MIGRATION_LOG_CHANNEL_ID: Joi.string().allow('').default(''), // Slack channel ID for migration progress/error logs (defaults to #slack-migration-update)
  SLACK_MIGRATION_CREATOR_EMAIL: Joi.string().email().allow('').default(''), // Service-account email used to create migrated Slack channels
  // Google Sheets — Nightly Slack Migration
  // Uses GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET (config.email). Only needs a refresh token with Sheets scope.
  // One-time setup: https://developers.google.com/oauthplayground → scope: https://www.googleapis.com/auth/spreadsheets
  MIGRATION_SHEETS_REFRESH_TOKEN: Joi.string().allow('').default(''), // OAuth2 refresh token with spreadsheets scope
  MIGRATION_SHEET_ID: Joi.string().allow('').default(''), // Google Spreadsheet ID
  ENABLE_SLACK_MIGRATION_WORKER: Joi.boolean().default(false), // Toggle nightly migration cron on/off
  // Per-workspace Slack bot config (JSON keyed by Xyne workspaceId). Falls back to flat vars if empty.
  MIGRATION_SLACK_BOT_CONFIGS: Joi.string().allow('').default('{}'),
  SLACK_MIGRATION_CONCURRENCY: Joi.number().integer().min(1).default(2), // Max channels processed in parallel
  SLACK_MIGRATION_SYNC_CRON: Joi.string().default('30 18 * * *'), // Nightly sync cron (default: 12 AM IST = 18:30 UTC)
  SLACK_MIGRATION_CLEANUP_CRON: Joi.string().default('30 1 * * *'), // Cleanup cron (default: 7 AM IST = 01:30 UTC)
  SLACK_MIGRATION_NOTIFICATIONS_ENABLED: Joi.boolean().default(true), // Enable/disable Slack postMessage notifications during migration
  SYNC_DM_CONCURRENCY: Joi.number().integer().min(1).default(3), // Max DMs/group-DMs migrated in parallel (/sync-dm)
  SYNC_DM_LOG_CHANNEL: Joi.string().allow('').default(''), // Default Slack channel for /sync-dm updates; per-workspace override via MIGRATION_SLACK_BOT_CONFIGS[].syncDmLogChannelId
  // Zoho Integration
  // SAM Service Configuration
  SAM_BASE_URL: Joi.string().uri().default(''),
  SAM_API_KEY: Joi.string().allow('').default(''),
  // LiveKit Configuration
  // The development key pair ships in LiveKit's own published sample config, so a
  // deployment that keeps it signs room tokens anyone can mint. Empty stays valid:
  // deployments without calls do not configure LiveKit at all.
  // With the egress gateway (TRANSIT_PROXY_EGRESS_URL) the pair is opaque here, only passed on, and the
  // gateway does everything that needs it. With no gateway and ENABLE_DB_ENCRYPTION off it is the plain
  // pair, and the backend signs with it (sendLivekit).
  LIVEKIT_API_KEY: Joi.string().allow('').invalid('devkey').default('').messages({
    'any.invalid': 'LIVEKIT_API_KEY must not be the published development key',
  }),
  LIVEKIT_API_SECRET: Joi.string().allow('').invalid('devsecret').default('').messages({
    'any.invalid': 'LIVEKIT_API_SECRET must not be the published development secret',
  }),
  // The pair LiveKit signs its webhooks with, when it has one of its own (held as the pair above is). Without
  // it, webhooks are checked with the pair above, which is accepted either way.
  LIVEKIT_WEBHOOK_API_KEY: Joi.string().allow('').default(''),
  LIVEKIT_WEBHOOK_API_SECRET: Joi.string().allow('').default(''),
  LIVEKIT_URL: Joi.string().default('ws://localhost:7880'),
  LIVEKIT_CLIENT_URL: Joi.string().default('http://localhost:7880'),
  LIVEKIT_SERVER_URL: Joi.string().default('ws://localhost:7880'),
  // 32 random bytes, base64. Only for calls that were activated with a key derived from it
  // (callEncryptionService) before `encryption-service` became the only key source: the backend still
  // needs it to hand out their keys. New calls never use it.
  CALL_E2EE_MASTER_KEY: Joi.string().allow('').base64().default(''),
  // Version of CALL_E2EE_MASTER_KEY. Calls pin the version current when they activate.
  CALL_E2EE_MASTER_KEY_VERSION: Joi.number().integer().min(1).default(1),
  // Rotation: JSON object of version -> base64 master key for versions that calls still
  // in progress were activated with, e.g. {"1":"<old key>"}. Remove a version once no
  // call activated with it is live.
  CALL_E2EE_PREVIOUS_MASTER_KEYS: Joi.string()
    .allow('')
    .default('')
    .custom((value: string, helpers) => {
      if (!value) return value;
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        return helpers.message({ custom: 'CALL_E2EE_PREVIOUS_MASTER_KEYS must be a JSON object of version -> base64 key' });
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return helpers.message({ custom: 'CALL_E2EE_PREVIOUS_MASTER_KEYS must be a JSON object of version -> base64 key' });
      }
      for (const [version, key] of Object.entries(parsed as Record<string, unknown>)) {
        if (!/^[1-9]\d*$/.test(version) || typeof key !== 'string' || !key) {
          return helpers.message({ custom: `CALL_E2EE_PREVIOUS_MASTER_KEYS has an invalid entry for version "${version}"` });
        }
      }
      return value;
    }),
  // Where keys of newly activated calls come from: the encryption service (random per call, released
  // encrypted to each joiner; the backend never holds it). A call keeps the source it activated with.
  // `derived` (the backend works the key out from CALL_E2EE_MASTER_KEY) is no longer accepted:
  // CALL_E2EE_KEY_SOURCE: Joi.string().valid('derived', 'encryption-service').default('derived'),
  CALL_E2EE_KEY_SOURCE: Joi.string().valid('encryption-service').default('encryption-service'),
  // Call Recording Configuration
  // Segments of encrypted calls' recordings are sealed; the stitch worker opens them.
  CALL_RECORDING_SEGMENT_ENCRYPTION: Joi.boolean().default(false),
  // Server public keys the stitch worker opens segment keys against:
  // "<version>:<base64 uncompressed P-256 point>", comma separated.
  CALL_RECORDING_PROXY_SERVER_KEYS: Joi.string().allow('').default(''),
  CALL_RECORDING_RETENTION_DAYS: Joi.number().integer().min(0).default(0).max(365),
  SCREEN_RECORDING_RETENTION_DAYS: Joi.number().integer().min(0).default(30),
  FCM_PROJECT_ID: Joi.string().allow('').default(''),
  FCM_SERVICE_ACCOUNT_BASE64: Joi.string().allow('').default(''),
  APNS_KEY_ID: Joi.string().allow('').default(''),
  APNS_TEAM_ID: Joi.string().allow('').default(''),
  APNS_BUNDLE_ID: Joi.string().allow('').default(''),
  APNS_P8_BASE64: Joi.string().allow('').default(''),
  // Y-Sweet Configuration
  Y_SWEET_URL: Joi.string().default('http://localhost:8080'),
  // The backend's own P-256 private key (PKCS#8 PEM) for its calls to y-sweet, used for nothing else.
  Y_SWEET_BACKEND_PRIVATE_KEY: Joi.string().allow('').default(''),
  Y_SWEET_BACKEND_KEY_ID: Joi.string().allow('').default('spaces-ysweet-1'),
  // y-sweet's public keys for its signed calls: JSON {"<kid>":"<SPKI PEM>"} (not secret).
  Y_SWEET_SERVICE_PUBLIC_KEYS: Joi.string().allow('').default(''),
  // y-sweet's object prefix in GCS_CANVAS_BUCKET_NAME (its STORAGE_PREFIX, or the path of its
  // gs:// store); docs are at <prefix>/<docId>/data.ysweet.
  Y_SWEET_STORAGE_PREFIX: Joi.string().allow('').default(''),
  // Canvas content encryption: new canvases get their own key, and Y-Sweet holds their letters and
  // values encrypted. Needs ENABLE_DB_ENCRYPTION and ENC_WORKSPACE_PROVISION.
  CANVAS_CONTENT_ENCRYPTION_ENABLED: Joi.boolean()
    .default(false)
    .when('ENABLE_DB_ENCRYPTION', { is: false, then: Joi.valid(false) })
    .when('ENC_WORKSPACE_PROVISION', { is: false, then: Joi.valid(false) })
    .messages({
      'any.only':
        'CANVAS_CONTENT_ENCRYPTION_ENABLED needs ENABLE_DB_ENCRYPTION and ENC_WORKSPACE_PROVISION both true',
    }),
  // LiteLLM Configuration for AI Agents
  LITELLM_BASE_URL: Joi.string().default(''),
  LITELLM_API_KEY: Joi.string().allow('').default(''),
  ASK_AI_LITELLM_API_KEY: Joi.string().allow('').default(''),
  // Document outline generation (BaseStrategy.buildDocumentOutline) — an extra LLM
  // call per ingested document. Disable independently of the shared LiteLLM config.
  DOCUMENT_OUTLINE_ENABLED: Joi.boolean().default(true),
  IMAGE_GENERATION_ENDPOINT: Joi.string().default(''),
  IMAGE_GENERATION_MODEL: Joi.string().default(''),
  ACTIVITY_CLASSIFICATION_LITELLM_API_KEY: Joi.string().allow('').default(''),
  // Dedicated LiteLLM key for thread-type classification; falls back to the org's when unset.
  THREAD_TYPE_CLASSIFICATION_LITELLM_API_KEY: Joi.string().allow('').default(''),
  // LiteLLM config specifically for call features (transcript summary, PRD, detailed summary)
  CALL_LITELLM_API_KEY: Joi.string().allow('').default(''),
  CALL_LITELLM_MODEL: Joi.string().default(''),
  // Per-user "fast" / "thinking" model tiers for recording summary generation.
  // Same CALL_LITELLM_API_KEY for both; both fall back to CALL_LITELLM_MODEL.
  CALL_RECORDING_FAST_LITELLM_MODEL: Joi.string().allow('').default(''),
  CALL_RECORDING_THINKING_LITELLM_MODEL: Joi.string().allow('').default(''),
  // Run call/recording/summary-template LLM tasks on the Claw `call-intelligence`
  // agent instead of calling LiteLLM directly.
  CALL_AI_USE_CLAW_AGENT: Joi.boolean().default(false),
  ACTIVITY_CLASSIFICATION_MODEL: Joi.string().default(''),
  // Working Hours Configuration (in IST)
  WORKING_HOUR_START: Joi.number().default(11),
  WORKING_HOUR_END: Joi.number().default(19),
  ENABLE_NOTIFICATION_WORKER: Joi.boolean().default(false),
  ENABLE_MESSAGE_CLASSIFICATION: Joi.boolean().default(false),
  // What the dedicated classification key serves.
  MESSAGE_CLASSIFIER_MODEL: Joi.string().default('open-fast'),
  ENABLE_TICKET_CLEANUP_WORKER: Joi.boolean().default(false),
  ENABLE_WORKER_SCHEDULER: Joi.boolean().default(true),

  // @xyne/workflow-sdk
  ENABLE_WORKFLOWS_WORKER: Joi.boolean().default(false),
  WORKFLOWS_WORKER_CONCURRENCY: Joi.number().integer().min(1).default(3),
  WORKFLOWS_LOCK_DURATION_MS: Joi.number().integer().min(60_000).default(15 * 60 * 1000),
  WORKFLOWS_BASE_URL: Joi.string().allow('').default(''),
  // Server public keys the workflow workers seal their writes to:
  // "<version>:<base64 uncompressed P-256 point>", comma separated.
  WORKFLOW_PROXY_SERVER_KEYS: Joi.string().allow('').default(''),
  // Code execution for workflows (CODE step, run_code): each run in a fresh Kata sandbox via
  // xyne-claw-auth → xyne-claw (XYNE_CLAW_AUTH_URL / INTERNAL_S2S_KEY). Set it on the process that
  // runs workflow steps (the workflows worker). Off: CODE steps fail closed.
  ENABLE_WORKFLOWS_SANDBOX: Joi.boolean().default(false),
  ENABLE_CONVERSATIONAL_FLOW_WORKER: Joi.boolean().default(false),
  CONVERSATIONAL_FLOW_WORKER_CONCURRENCY: Joi.number().integer().min(1).default(50),
  CONVERSATIONAL_FLOW_LOCK_DURATION_MS: Joi.number().integer().min(60_000).default(60_000),
  ENABLE_RECAP_SCHEDULER: Joi.boolean().default(true),
  RECAP_GENERATION_CRON: Joi.string().default('15 0 * * *'), //5:45 IST daily
  RECAP_CLEANUP_CRON: Joi.string().default('30 23 * * *'), //5:00 IST daily
  RECAP_RETENTION_DAYS: Joi.number().default(30),
  ENABLE_DESK_REPORT_SCHEDULER: Joi.boolean().default(false),
  DESK_REPORT_GENERATION_CRON: Joi.string().default('30 22 * * *'), //4:00 IST daily
  DESK_REPORT_CLEANUP_CRON: Joi.string().default('30 21 * * *'), //3:00 IST daily
  DESK_REPORT_RETENTION_DAYS: Joi.number().default(3),
  RECENT_VISITED_LOOKBACK_DAYS: Joi.number().integer().min(1).default(7),
  ACTIVITY_CLASSIFICATION_MAX_RETRIES: Joi.number().default(2),
  TICKET_DESC_CLEAN_MODEL: Joi.string().default(''),
  TICKET_DESC_CLEAN_MAX_RETRIES: Joi.number().default(3),
  LLM_REQUEST_TIMEOUT_MS: Joi.number().default(120000),
  TEAM_INTELLIGENCE_LLM_MODEL: Joi.string().default('open-fast'),
  TEAM_INTELLIGENCE_LLM_REQUEST_TIMEOUT_MS: Joi.number().default(120000),
  TEAM_INTELLIGENCE_LLM_GLOBAL_CONCURRENCY: Joi.number().integer().min(1).default(8),
  TEAM_INTELLIGENCE_SECTION_CONCURRENCY: Joi.string().allow('').default(''),
  TEAM_INTELLIGENCE_USER_SECTION_CONCURRENCY: Joi.string().allow('').default(''),
  TEAM_INTELLIGENCE_TEAM_SECTION_CONCURRENCY: Joi.string().allow('').default(''),
  TEAM_INTELLIGENCE_ORG_SECTION_CONCURRENCY: Joi.string().allow('').default(''),
  LANGFUSE_SECRET_KEY: Joi.string().allow('').default(''),
  LANGFUSE_PUBLIC_KEY: Joi.string().allow('').default(''),
  LANGFUSE_BASE_URL: Joi.string().allow('').default(''),
  MESSAGE_CLASSIFIER_URL: Joi.string().uri().default('http://localhost:8082'),
  MESSAGE_CLASSIFIER_TIMEOUT_MS: Joi.number().default(5000),
  // Jev — the typed classifier behind the cmd+K AI overview (services/queryIntent).
  // Unset key => never called. Point URL/model at any service speaking the same wire
  // format. The model is pinned, not a floating alias: the probability thresholds in
  // services/queryIntent and services/radar are only valid for the model they were
  // tuned on.
  JEV_API_KEY: Joi.string().allow('').default(''),
  JEV_URL: Joi.string().uri().default('https://api.typesafe.ai/v1/systemone'),
  JEV_MODEL: Joi.string().default('jev-1.13.0'),
  // XOR — same wire format as Jev, on LiteLLM's /v1/decisions. Unset XOR_URL => XOR is
  // whatever JEV_URL points at when set explicitly, as before these existed.
  XOR_URL: Joi.string().uri().allow('').default(''),
  // Required with XOR_URL: without it every XOR feature would switch off silently.
  XOR_API_KEY: Joi.when('XOR_URL', {
    is: Joi.string().min(1),
    then: Joi.string().required(),
    otherwise: Joi.string().allow('').default(''),
  }),
  XOR_MODEL: Joi.string().default('xor-latest'),
  // The engine that answers typed decision questions live (services/decision): xor or jev. The
  // LLM is only ever asked to compare: the features gate on probabilities it does not give.
  DECISION_ENGINE: Joi.string().valid('xor', 'jev').default('xor'),
  // Desk AI, from env only (not Superposition). The XOR switches take effect with XOR_URL and
  // XOR_API_KEY (or an explicit JEV_URL and JEV_API_KEY); off, or when XOR has no answer, the LLM decides.
  TICKET_DUPLICATE_XOR_ENABLED: Joi.boolean().default(false),
  TICKET_DUPLICATE_XOR_THRESHOLD: Joi.number().min(0).max(1).default(0.75),
  TICKET_DUPLICATE_MODEL: Joi.string().default('glm-flash-experimental'),
  TICKET_DUPLICATE_XOR_SIMILAR_THRESHOLD: Joi.number().min(0).max(1).default(0.5),
  TICKET_DUPLICATE_XOR_SHADOW: Joi.boolean().default(false),
  TICKET_DUPLICATE_LLM_FALLBACK: Joi.boolean().default(true),
  EMAIL_CLASSIFICATION_XOR_ENABLED: Joi.boolean().default(false),
  EMAIL_CLASSIFICATION_MODEL: Joi.string().default('glm-flash-experimental'),
  PRIORITY_CLASSIFICATION_XOR_ENABLED: Joi.boolean().default(false),
  TICKET_FIELD_SUGGESTIONS_XOR_ENABLED: Joi.boolean().default(false),
  DESK_SUMMARISER_MODEL: Joi.string().default('glm-flash-experimental'),
  ATTACHMENT_SUMMARISER_MODEL: Joi.string().default('kimi-latest'),
  TAG_GENERATION_MODEL: Joi.string().default('glm-flash-experimental'),
  TAG_GENERATION_XOR_ENABLED: Joi.boolean().default(false),
  SHADOW_TAG_GENERATION_ENABLED: Joi.boolean().default(false),
  SHADOW_TAG_GENERATION_LOG_ENABLED: Joi.boolean().default(false),
  TITLE_GENERATOR_MODEL: Joi.string().default('glm-flash-experimental'),
  TICKET_BOARD_MODEL: Joi.string().default('glm-flash-experimental'),
  EMAIL_QUICK_REWRITE_MODEL: Joi.string().default('glm-flash-experimental'),
  // Decision evaluation: every decision is also queued for the other engines, to compare them.
  DECISION_EVAL_ENABLED: Joi.boolean().default(false),
  DECISION_EVAL_CONCURRENCY: Joi.number().integer().min(1).default(4),
  ELEVENLABS_API_KEY: Joi.string().allow('').default(''),
  ELEVENLABS_API_URL: Joi.string().uri().default('https://api.elevenlabs.io'),
  ELEVENLABS_STT_MODEL: Joi.string().default('scribe_v2_realtime'),
  ELEVENLABS_TTS_MODEL: Joi.string().default('eleven_flash_v2_5'),
  ELEVENLABS_TTS_VOICE_ID: Joi.string().allow('').default(''),
  VOICE_INPUT_STT_STREAM_PROVIDER: Joi.string().valid('google', 'elevenlabs').default('google'),
  TTS_PROVIDER: Joi.string().valid('azure', 'elevenlabs').default('azure'),
  // Genius Bot API Configuration
  GENIUS_API_URL: Joi.string().uri().default('http://localhost:8000'),
  GENIUS_API_KEY: Joi.string().allow('').default(''),
  QUERY_ROUTING_KEY: Joi.string().allow('').default(''),
  // UPI Analytics Bot API Configuration
  GENIUS_UPI_ANALYTICS_API_URL: Joi.string().uri().default('http://localhost:8000'),
  GENIUS_UPI_ANALYTICS_API_KEY: Joi.string().allow('').default(''),
  GENIUS_UPI_ANALYTICS_USERNAME: Joi.string().allow('').default(''),
  // Xyne Investigation API Configuration
  XYNE_API_KEY: Joi.string().allow('').default(''),
  // Transcription Agent API Key (for S2S authentication)
  TRANSCRIPTION_AGENT_API_KEY: Joi.string().default(''),
  // Transcription agent (its agent_name) for every call when Superposition isn't used; checked at PYTHON_AGENT_URL/health
  TRANSCRIPTION_AGENT_NAME: Joi.string().allow('').default(''),
  // Mettle user sync webhook API Key (for S2S authentication)
  METTLE_USER_SYNC_API_KEY: Joi.string().allow('').default(''),
  // Team intelligence sync API Key (for S2S authentication)
  TEAM_INTELLIGENCE_SYNC_API_KEY: Joi.string().allow('').default(''),
  // Telepresence monitoring sync API Key (for S2S authentication)
  TELEPRESENCE_MONITORING_API_KEY: Joi.string().allow('').default(''),
  // Max allowed range (in days) for telepresence health time-series queries
  TELEPRESENCE_MONITORING_LIFESPAN: Joi.number().integer().positive().default(7),
  // API-support CSAT sync API Key (for S2S authentication) — shared by any external system posting CSAT results
  API_SUPPORT_CSAT_API_KEY: Joi.string().allow('').default(''),
  // Mettle API Configuration (for fetching employee details)
  METTLE_API_BASE_URL: Joi.string().uri().default(''),
  METTLE_TOKEN: Joi.string().allow('').default(''),
  // Superposition Configuration
  SUPERPOSITION_ENDPOINT: Joi.string().uri().default('http://localhost:9999'),
  SUPERPOSITION_TOKEN: Joi.string().allow('').default('123456'),
  SUPERPOSITION_ORG_ID: Joi.string().allow('').default('localorg'),
  SUPERPOSITION_WORKSPACE_ID: Joi.string().allow('').default('test'),
  SUPERPOSITION_LOTUS_WORKSPACE_ID: Joi.string().allow('').default('lotus'),
  SUPERPOSITION_POLLING_INTERVAL: Joi.number().default(60000), // 60 seconds in milliseconds
  SUPERPOSITION_TIMEOUT: Joi.number().default(30000), // 30 seconds in milliseconds
  // JSON object of Superposition key -> value: the default a read gets when Superposition has no
  // value for the key (see superpositionDefault). Unset keys keep the code's own default.
  SUPERPOSITION_DEFAULTS: Joi.string().allow('').default(''),
  // Jenkins Configuration
  JENKINS_BASE_URL: Joi.string().uri().default(''),
  JENKINS_JOB_PATH: Joi.string().default(''),
  JENKINS_USERNAME: Joi.string().allow('').default(''),
  JENKINS_API_TOKEN: Joi.string().allow('').default(''),
  QUESTION_TIMEOUT_MINUTES: Joi.number().default(2),
  // Default model ID for config sync service
  DEFAULT_MODEL_ID: Joi.string().default(''),
  DEFAULT_MODEL_NAME: Joi.string().default(''),
  // Default workspace ID for integrations that need it
  DEFAULT_WORKSPACE_ID: Joi.string().allow('').default(''),
  // Xyne AI Extended; when set, Ask AI offers its web search switch
  XYNE_AI_EXTENDED_URL: Joi.string().uri().allow('').default(''),
  // Otel Configuration
  ENABLE_OTEL_METRICS: Joi.boolean().default(true),
  OTEL_BASE_URL: Joi.string().default('http://localhost:4318'),
  OTEL_SERVICE_NAME: Joi.string().default('xyne-spaces-backend'),
  OTEL_EXPORT_INTERVAL_MS: Joi.number().default(60000),
  // Per-query ACL coverage metric db_query_total{site, category} (database/tenant/queryMetrics.ts). Off by default: it reads the call site of every query.
  ENABLE_ACL_QUERY_METRICS: Joi.boolean().default(false),
  SCM_WEBHOOK_SECRET: Joi.string().default(''),
  BITBUCKET_SSH_BASE_URL: Joi.string().allow('').default(''),
  BITBOT_BASE_URL: Joi.string().allow('').default(''),
  // Bitbucket Configuration
  BITBUCKET_BASE_URL: Joi.string().allow('').default(''),
  JENKINS_WEBHOOK_SECRET: Joi.string().allow('').default(''),
  //Presence Queue Configuration
  PRESENCE_CLEANUP_INTERVAL_MS: Joi.number().default(600000),
  PRESENCE_OFFLINE_GRACE_PERIOD_MS: Joi.number().default(300000),
  // Pulse Integration
  PULSE_ENABLED_CHANNELS: Joi.string().allow('').default(''),
  PULSE_API_URL: Joi.string().uri().default(''),
  PULSE_AUTHORIZATION: Joi.string().allow('').default(''),
  // Thread catch-up summary — comma-separated channel IDs, or "all" for every channel (empty = disabled everywhere)
  THREAD_SUMMARY_ENABLED_CHANNELS: Joi.string().allow('').default(''),
  THREAD_SUMMARY_MIN_MESSAGES: Joi.number().integer().min(0).default(6),
  THREAD_SUMMARY_MESSAGE_LIMIT: Joi.number().integer().min(1).default(300),
  THREAD_SUMMARY_LLM_TIMEOUT_MS: Joi.number().integer().min(1).default(300000),
  THREAD_SUMMARY_MIN_SUMMARY_MAX_TOKENS: Joi.number().integer().min(1).default(4000),
  THREAD_SUMMARY_MAX_SUMMARY_MAX_TOKENS: Joi.number().integer().min(1).default(20000),
  THREAD_SUMMARY_TRANSCRIPT_CHARS_PER_MAX_TOKEN: Joi.number().integer().min(1).default(10),
  // Jira Configuration
  JUSPAY_JIRA_BASEURL: Joi.string().uri().default(''),
  JIRA_EULER_BOT_EMAIL: Joi.string().allow('').default(''),
  JIRA_EULER_BOT_AUTH_TOKEN: Joi.string().allow('').default(''),
  JIRA_MIGRATION_BOT_EMAIL: Joi.string().allow('').default(''),
  JIRA_MIGRATION_BOT_AUTH_TOKEN: Joi.string().allow('').default(''),
  ENCRYPTION_KEY: Joi.string().allow('').default(''),
  // 32 random bytes as 64 hex characters. HMAC key for form_entity_values.textHash, which text
  // custom-field filters match on. Changing it means recomputing every stored textHash. Not needed by the
  // orchestrator process (ORCHESTRATOR_PORT): the Vespa gateway hashes form fields there.
  FORM_FIELD_TEXT_HASH_KEY: Joi.string().hex().length(64).empty('').when('ORCHESTRATOR_PORT', { is: Joi.exist(), then: Joi.optional(), otherwise: Joi.required() }),
  // Stored text and stored files encrypted at rest (needs the encryption service; the backend stops at boot
  // without its signing key). One-way in production.
  // Required in production, so a missing or misspelt name stops the start instead of turning encryption off.
  ENABLE_DB_ENCRYPTION: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().required(),
    otherwise: Joi.boolean().default(false),
  }),
  // Plaintext bytes per chunk of an encrypted file (@xyne/shared file-container), for files
  // encrypted from now on: each file records its own chunk size, so changing this leaves
  // existing files readable.
  STORAGE_FILE_CHUNK_SIZE: Joi.number().integer().min(4 * 1024).max(4 * 1024 * 1024).default(1024 * 1024),
  // How long the fetched encrypted-fields config is cached before a background refresh; the rollout
  // latency of a config change.
  ENCRYPTED_FIELDS_CACHE_TTL_MS: Joi.number().integer().min(1000).default(15 * 60 * 1000),
  // How long the client manifests' REQUEST rules (which API skips transform-request) are cached
  // before a background refresh; the rollout latency of a manifest change.
  REQUEST_RULES_CACHE_TTL_MS: Joi.number().integer().min(1000).default(5 * 60 * 1000),
  ENC_ORG_PROVISION: Joi.boolean().default(false),
  ENC_WORKSPACE_PROVISION: Joi.boolean().default(false),
  JIRA_MIGRATION_USER_MAP_CSV_LOCATION: Joi.string()
    .allow('')
    .default(''),
  JIRA_MIGRATION_ISSUE_PAGE_SIZE: Joi.number().integer().min(1).max(500).default(25),
  // Default to a conservative delay to avoid accidental Jira API hammering in environments
  // where `JIRA_MIGRATION_BATCH_DELAY_MS` isn't explicitly set.
  JIRA_MIGRATION_BATCH_DELAY_MS: Joi.number().integer().min(0).max(600000).default(5000),
  JIRA_MIGRATION_REPORT_CANVAS_CHANNEL_ID: Joi.string().allow('').default(''),
  // Confluence migration configuration
  CONFLUENCE_BASE_URL: Joi.string().allow('').default(''),
  CONFLUENCE_EMAIL: Joi.string().allow('').default(''),
  CONFLUENCE_API_TOKEN: Joi.string().allow('').default(''),
  CONFLUENCE_AUTH_TOKEN: Joi.string().allow('').default(''),
  CONFLUENCE_MIGRATION_FALLBACK_EMAIL: Joi.string().email().default(''),
  CONFLUENCE_IMPORT_BATCH_SIZE: Joi.number().integer().min(1).default(50),
  CONFLUENCE_IMPORT_BATCH_COOLDOWN_MS: Joi.number().integer().min(0).default(5000),
  // Bit-Bot Integration
  ENABLE_FILE_INDEXING: Joi.boolean().default(false),
  // When true, Drive imports are handed to the dedicated background worker (run in
  // worker.ts). When false, the API process runs the import itself (fallback).
  ENABLE_DRIVE_IMPORT_WORKER: Joi.boolean().default(false),
  // Drive import caps (set on whichever process downloads: the drive-import worker,
  // or the API when ENABLE_DRIVE_IMPORT_WORKER is false). Bytes are absolute values.
  DRIVE_IMPORT_MAX_FILE_BYTES: Joi.number().integer().min(1).default(100 * 1024 * 1024), // 100 MB / file
  DRIVE_IMPORT_MAX_FILES: Joi.number().integer().min(1).default(7000), // files per folder import
  DRIVE_IMPORT_MAX_TOTAL_BYTES: Joi.number().integer().min(1).default(1024 * 1024 * 1024), // 1 GB / folder
  DRIVE_IMPORT_MAX_DEPTH: Joi.number().integer().min(1).default(40), // folder nesting depth
  // Google Meet's own transcripts, read through the Meet REST API. Turning this on adds
  // two Meet scopes to "Connect Google Calendar": the Google Cloud project must have the
  // Meet REST API enabled and both scopes on its OAuth consent screen first.
  GOOGLE_MEET_TRANSCRIPTS_ENABLED: Joi.boolean().default(false),
  VESPA_QUEUE_NAMES: Joi.string().default('vespa-ingestion,vespa-files'),
  // 8083, not 8080: y-sweet owns 8080, so docker-compose.dev.yml publishes Vespa's feed port on 8083.
  VESPA_FEED_URL: Joi.string().uri().default('http://127.0.0.1:8083'),
  VESPA_QUERY_URL: Joi.string().uri().default('http://127.0.0.1:8081'),
  // The second brain's Claw routes (/vespaSearch/claw/brain/*): off answers 404.
  ENABLE_BRAIN_SEARCH: Joi.boolean().default(false),
  // Brain ingestion (brain-ingest-flow.md): Brain collections, their indexing into the brain schemas, the inbox
  // and the Build card. Off: no Brain is created and brain files aren't indexed. Independent of ENABLE_FILE_INDEXING.
  // In production only with client encryption: without it a person's private pages would be stored and indexed readable.
  ENABLE_BRAIN_INGEST: Joi.boolean()
    .default(false)
    .when('NODE_ENV', { is: 'production', then: Joi.when('ENABLE_DB_ENCRYPTION', { is: true, otherwise: Joi.valid(false) }) }),
  // Bearer tokens for a gateway behind VESPA_QUERY_URL / VESPA_FEED_URL. Empty: no Authorization header, for a
  // Vespa reached directly.
  VESPA_QUERY_TOKEN: Joi.string().min(32).allow('').default(''),
  VESPA_FEED_TOKEN: Joi.string().min(32).allow('').default(''),
  // The Vespa gateway as a transform only: it hashes documents and rewrites searches, and this process sends
  // them to Vespa itself (VESPA_FEED_URL / VESPA_QUERY_URL then point at Vespa, with no tokens). Unset: the gateway, if
  // any, sits in front of Vespa at those URLs.
  VESPA_GATEWAY_URL: Joi.string().uri().empty(''),
  VESPA_GATEWAY_TOKEN: Joi.string().min(32).allow('').default(''),
  // The orchestrator, the one way into Vespa when indexing runs in its own network: a process with ORCHESTRATOR_PORT
  // (src/orchestrator.ts) builds and writes the documents the worker sends (POST /index) and runs searches (POST /search).
  // A process with ORCHESTRATOR_URL sends its searches there, and its lanes send their rows there, at most
  // ORCHESTRATOR_PUSH_WINDOW in flight. Both sides share ORCHESTRATOR_TOKEN. Unset: indexing and searches stay in process.
  ORCHESTRATOR_PORT: Joi.number().port().empty(''),
  ORCHESTRATOR_URL: Joi.string().uri().empty(''),
  ORCHESTRATOR_TOKEN: Joi.string().min(32).allow('').default(''),
  ORCHESTRATOR_PUSH_WINDOW: Joi.number().integer().min(1).empty('').default(10),
  // Files go to the orchestrator's POST /index-files with their own window, so slow builds never hold up the normal flow.
  ORCHESTRATOR_FILE_PUSH_WINDOW: Joi.number().integer().min(1).empty('').default(10),
  VESPA_CONFIG_SERVER_URL: Joi.string().uri().default('http://127.0.0.1:19071'),
  // When Vespa holds hashed values (encryption gateway), search hits are refilled from Postgres before they are shown.
  VESPA_HYDRATE_RESULTS_FROM_DB: Joi.boolean().default(true),
  // Microsoft Graph API
  MICROSOFT_GRAPH_BASE_URL: Joi.string().uri().default('https://graph.microsoft.com/v1.0'),
  MICROSOFT_GRAPH_CLIENT_STATE_BACKFILL_ENABLED: Joi.boolean().default(false),
  // XYNE Claw Integration (Ask AI v2)
  // Off on a stack with no Claw (no claw-auth to ask): every installed app is then an APP, never an AGENT.
  XYNE_CLAW_ENABLED: Joi.boolean().default(true),
  XYNE_CLAW_URL: Joi.string().uri().default('http://localhost:3002'),
  // EC P-256 private key (PKCS#8 PEM) that signs Spaces→claw-auth delegation tokens
  // (services/clawDelegationToken.ts). claw-auth holds the public key.
  CLAW_DELEGATION_PRIVATE_KEY: Joi.string().allow('').default(''),
  // The shared key of the non-Claw internal routes (validateS2SKey); Claw services sign instead.
  INTERNAL_S2S_KEY: Joi.string().allow('').default(''),
  CLAW_DELEGATION_KEY_ID: Joi.string().allow('').default('spaces-1'),
  // Spaces' other public keys during a rotation (docs/setup/service-keys.md): JSON {"<kid>":"<SPKI PEM>"}.
  CLAW_DELEGATION_PUBLIC_KEYS: Joi.string().allow('').default(''),
  // claw-auth's public keys for its service assertions: JSON {"<kid>":"<SPKI PEM>"} (not secret).
  CLAW_SERVICE_PUBLIC_KEYS: Joi.string().allow('').default(''),
  CLAW_RUNTIME_PUBLIC_KEYS: Joi.string().allow('').default(''),
  // Claw's data plane's public keys, for scheduled jobs' tickets (claw/botNote.ts).
  CLAW_DATA_PLANE_PUBLIC_KEYS: Joi.string().allow('').default(''),
  // The /api/claw-agents/service routes answer only with a bot note (claw/botNote.ts).
  XYNE_CLAW_AUTH_URL: Joi.string().uri().default('http://localhost:3003'),
  XYNE_CLAW_WEBHOOK_URL: Joi.string().uri().default('http://localhost:3003/claw/api/v1/webhook'),
  XYNE_CLAW_AUTH_CALLBACK_URL_AUTOMATION: Joi.string()
    .uri()
    .default('http://localhost:3003/claw/api/v1/webhook'),
  XYNE_CLAW_CALLBACK_URL: Joi.string().allow('').default('http://localhost:3001'),
  ASK_AI_VERSION: Joi.string().valid('v1', 'v2').default('v2'),
  // Stringified JSON mapping external webhook hosts to in-cluster pod base URLs.
  // e.g. {"claw.example.com":"http://claw-auth.svc.cluster.local:3003"}
  INTERNAL_APP_HOST_MAP: Joi.string().allow('').default(''),
  // Comma-separated host suffixes refused for outbound external fetches (e.g. link
  // preview). Include the leading dot, e.g. ".internal.example.net,.svc.cluster.local".
  SSRF_BLOCKED_HOST_SUFFIXES: Joi.string().allow('').default(''),
  // Egress proxy (Squid) every deployed stack routes outbound internet calls through.
  // safeWebhookFetch sends through it when set; empty = direct, pinned connection (local dev).
  HTTPS_PROXY: Joi.string().allow('').default(''),
  // The only hosts a workflow HTTP step may call through HTTPS_PROXY (comma-separated:
  // `api.example.com`, `*.example.com` for its subdomains, `host:port`). The SDK refuses any
  // other host, on every redirect too, before it reaches the proxy. Set it to the proxy's own
  // whitelist. Empty = the proxy alone decides. Unused without HTTPS_PROXY.
  WORKFLOW_EGRESS_ALLOWED_HOSTS: Joi.string().allow('').default(''),
  // Optional forward-proxy for the link-preview outbound fetch. When set, the preview
  // fetch is routed through it instead of connecting directly. Empty = direct (default).
  LINK_PREVIEW_EGRESS_PROXY_URL: Joi.string().allow('').default(''),
  // This pod's own P-256 private key (PKCS#8 PEM), which signs its internal service calls and nothing else.
  // Every pod running backend code (the API and each worker) has its own. Required, and checked, when
  // ENABLE_DB_ENCRYPTION is on (checkEncryptionSigningKey).
  SERVICE_SIGNING_KEY: Joi.string().allow('').default(''),
  // This worker's own P-256 key, "<version>:<hex private scalar>": the stitch worker opens recording segments
  // with it, the workflows and conversational flow workers seal their writes with it. Set only on those workers.
  SERVICE_ENCRYPTION_KEY: Joi.string().allow('').default(''),
  // Public keys that calls signed to this backend are checked against: JSON {"<kid>":"<SPKI PEM>"} (not secret).
  ENCRYPTION_SERVICE_PUBLIC_KEYS: Joi.string().allow('').default(''),
  // 64 hex Ed25519 seed, the backend's one token key: signs scope tokens on internal service calls, users'
  // access tokens and Claw user tokens (EdDSA); the backend verifies the last two with its public half. Set on
  // the backend (API) deployment only: workers carry the token their job was queued with, or one the backend
  // derives from it (/internal/scope-token/derive), and never get it.
  TOKEN_SIGNING_KEY: Joi.string().allow('').pattern(/^[0-9a-fA-F]{64}$/).default(''),
  // The public half of TOKEN_SIGNING_KEY (64 hex, the raw 32-byte Ed25519 public key), for workers: they verify
  // each job's scope token with it before trusting the workspace it names, and refuse a job whose token fails.
  // Not secret. Unused where TOKEN_SIGNING_KEY is set (its public half is derived).
  TOKEN_VERIFY_KEY: Joi.string().allow('').pattern(/^[0-9a-fA-F]{64}$/).default(''),
  ENCRYPTION_SERVICE_URL: Joi.string().uri().default('http://localhost:3012'),
  ENCRYPTION_REQUEST_TIMEOUT_MS: Joi.number().integer().min(1).default(5000),
  // The ingress and egress proxies are deployed. true:
  // - bots reach /api/apps only through the ingress proxy, so chat/postMessage and
  //   chat/updateMessage always go through the proxy and a bot that calls the
  //   backend directly is refused (TRANSIT_KEY_REQUIRED);
  // - call AI runs on the egress proxy (TRANSIT_PROXY_EGRESS_URL), so the backend never holds
  //   the summary or title in plaintext.
  // false (default, e.g. open source without encryption): the apps routes take plaintext as
  // before (a request that came through the proxy is refused, TRANSIT_PROXY_NOT_ENABLED, rather
  // than stored as something the backend cannot use), and call AI calls LiteLLM
  // directly (LITELLM_BASE_URL, CALL_LITELLM_API_KEY).
  TRANSIT_PROXY_ENABLED: Joi.boolean().default(false),
  // Sealed call transcripts: the transcription agent stores only the sealed object, never plaintext
  // (what it needs for it is relayed in /session). Off (default): the agent writes the plaintext .jsonl as before.
  TRANSCRIPT_SEALING_ENABLED: Joi.boolean().default(false),
  // When TRANSCRIPT_SEALING_ENABLED was switched on (ISO date). With sealing on, a call's readable .jsonl
  // transcript is refused unless the call started before this date. Empty (default): every readable one is refused.
  TRANSCRIPT_SEALING_SINCE: Joi.string().isoDate().allow('').default(''),
  // Egress proxy for app event webhooks. Set: external deliveries are posted by the proxy, never by the
  // backend. Empty = direct (default).
  TRANSIT_PROXY_EGRESS_URL: Joi.string().uri().allow('').default(''),
  // The egress proxy's key version.
  TRANSIT_PROXY_EGRESS_KEY_VERSION: Joi.number().integer().min(1).default(1),
  TRANSIT_PROXY_EGRESS_TIMEOUT_MS: Joi.number().integer().min(1).default(15000),
  // Claw calling as a user (/internal/claw/user/...). The backend mints a token for an agent run with
  // TOKEN_SIGNING_KEY (unset: none is minted) and verifies it in clawUserTokenClaims. It expires after
  // CLAW_USER_JWT_TTL_SECONDS and isn't refreshed: keep that above the 6 hours claw-auth uses a run's
  // token for (its CLAW_USER_TOKEN_TTL_SECONDS); the default adds 30 minutes for the run to start. Each call
  // carries when it was made, and is refused once older than CLAW_USER_REQUEST_MAX_AGE_SECONDS: Claw and the
  // backend run in one cluster on synced clocks.
  CLAW_USER_JWT_TTL_SECONDS: Joi.number().integer().min(60).default(6.5 * 60 * 60),
  CLAW_USER_REQUEST_MAX_AGE_SECONDS: Joi.number().integer().min(1).default(60),
  // Dedicated secret for POST /internal/users/deactivate, sent in the standard
  // X-Internal-Service-Secret header.
  USER_DEACTIVATION_SERVICE_SECRET: Joi.string().allow('').default(''),
  // mTLS certificate service (s2s). Empty url disables cert revocation.
  MTLS_SERVICE_URL: Joi.string().uri().allow('').default(''),
  // Spaces' own P-256 private key (PKCS#8 PEM) for its calls to the mTLS service, used for nothing else.
  MTLS_SPACES_PRIVATE_KEY: Joi.string().allow('').default(''),
  MTLS_SPACES_KEY_ID: Joi.string().allow('').default('spaces-mtls-1'),
  // The mTLS service's public keys for its signed calls: JSON {"<kid>":"<SPKI PEM>"} (not secret).
  MTLS_SERVICE_PUBLIC_KEYS: Joi.string().allow('').default(''),
  MTLS_SERVICE_REQUEST_TIMEOUT_MS: Joi.number().integer().min(1).default(5000),
  // Comma-separated Google OAuth error codes that, when returned by the client
  // that owns a refresh token, mean the token is permanently revoked.
  GOOGLE_AUTH_PERMANENT_ERRORS: Joi.string().default('invalid_grant,invalid_token'),
  GOOGLE_AUTH_CLIENT_ERRORS: Joi.string().default('unauthorized_client,invalid_client'),
  // Master switch for the session-refresh provider-revocation check (Google /
  // Microsoft verification + account-deactivation cleanup). When false, refresh
  // falls back to the legacy behaviour: session status + expiry only, no
  // provider call and no deactivation. Kill switch if provider verification
  // misbehaves in production.
  ENABLE_PROVIDER_REVOCATION_CHECK: Joi.boolean().default(true),
  // Email fetch
  EMAIL_FETCH_BATCH_SIZE: Joi.number().integer().default(10),
  EMAIL_FETCH_BATCH_DELAY_MS: Joi.number().integer().default(2000),
  GMAIL_WEBHOOK_MAX_BATCH: Joi.number().integer().min(1).default(50),
  EMAIL_MERGE_MODE_DEFAULT: Joi.string().valid('DISABLED', 'ENABLED').default('ENABLED'),
  // Docling Configuration
  DOCLING_ENABLED: Joi.boolean().default(false),
  DOCLING_BASE_URL: Joi.string().uri().allow('').default(''),
  DOCLING_HEALTH_ENDPOINT: Joi.string().default('/health'),
  DOCLING_PROCESS_ENDPOINT: Joi.string().default('/process-document/'),
  DOCLING_TIMEOUT_MS: Joi.number().default(240000),
  DOCLING_HEALTH_CACHE_TTL_MS: Joi.number().default(30000),
  DOCLING_DO_OCR: Joi.boolean().default(true),
  // ── Async OCR (Docling/LightOn) scheduler ──────────────────────────────────
  DOCLING_ASYNC_SCHEDULER_ENABLED: Joi.boolean().default(false),
  // When true, the file worker routes COLLECTION PDFs into the async OCR
  // scheduler instead of synchronous FileProcessor parsing.
  DOCLING_ROUTE_PDFS_TO_SCHEDULER: Joi.boolean().default(false),
  // Role for this process: splitter | submitter | result | writer | reaper | all | ''
  DOCLING_SCHEDULER_ROLE: Joi.string()
    .valid('', 'splitter', 'submitter', 'result', 'writer', 'reaper', 'all')
    .default(''),
  DOCLING_SCHEDULER_POLL_MS: Joi.number().default(1000),
  DOCLING_SCHEDULER_LEASE_MS: Joi.number().default(600000),
  DOCLING_SCHEDULER_SPLIT_CONCURRENCY: Joi.number().default(1),
  DOCLING_SCHEDULER_MAX_SPLIT_ATTEMPTS: Joi.number().default(3),
  DOCLING_SCHEDULER_ACTIVE_OCR_FILES: Joi.number().default(4),
  DOCLING_SCHEDULER_ADMITTED_PAGE_BUDGET: Joi.number().default(200),
  DOCLING_SCHEDULER_PER_FILE_INFLIGHT_PARTS: Joi.number().default(2),
  DOCLING_SCHEDULER_PER_FILE_INFLIGHT_PAGES: Joi.number().default(50),
  DOCLING_SCHEDULER_MAX_PART_ATTEMPTS: Joi.number().default(3),
  DOCLING_SCHEDULER_MAX_WRITE_ATTEMPTS: Joi.number().default(5),
  DOCLING_SCHEDULER_SUBMIT_CONCURRENCY: Joi.number().default(4),
  DOCLING_SCHEDULER_SUBMIT_CLAIM_BATCH_SIZE: Joi.number().default(4),
  DOCLING_SCHEDULER_SUBMIT_PREFETCH_MULTIPLIER: Joi.number().default(2),
  DOCLING_SCHEDULER_MAX_CONCURRENT_CLAIMERS: Joi.number().default(1),
  DOCLING_SCHEDULER_SUBMITTER_SHUTDOWN_DRAIN_MS: Joi.number().default(30000),
  DOCLING_SCHEDULER_ADMISSION_POLL_MS: Joi.number().default(2000),
  DOCLING_SCHEDULER_PERMIT_RECONCILE_BATCH: Joi.number().default(200),
  DOCLING_SCHEDULER_RETRY_BASE_MS: Joi.number().default(30000),
  DOCLING_SCHEDULER_RETRY_MAX_MS: Joi.number().default(600000),
  DOCLING_SCHEDULER_VESPA_WRITE_PERMITS: Joi.number().default(1),
  DOCLING_SCHEDULER_VESPA_WRITE_PERMIT_TTL_MS: Joi.number().default(1800000),
  DOCLING_SCHEDULER_VESPA_WRITE_TIMEOUT_MS: Joi.number().default(300000),
  DOCLING_SCHEDULER_MAX_VESPA_PAYLOAD_BYTES: Joi.number().default(9437184),
  DOCLING_PAGE_CHUNK_SIZE: Joi.number().default(25),
  // KB (collection) ingestion gets top priority. BullMQ: lower = higher priority
  // (delete=1). Docling OCR scheduler: higher = processed first (attachments=100).
  KB_INGESTION_QUEUE_PRIORITY: Joi.number().default(2),
  KB_INGESTION_OCR_PRIORITY: Joi.number().default(200),
  ATTACHMENT_OCR_PRIORITY: Joi.number().default(100),
  // Name-only file feed: insert just the file name first (highest priority) so it
  // is searchable in cmd+K within seconds, then a full feed enriches the same doc
  // with parsed content. FILE_NAME_ONLY_FEED_ENABLED gates the two-job behavior;
  // FILE_NAME_ONLY_FEED_PRIORITY is the BullMQ priority for the name-only job
  // (lower = higher; delete=1, so 1 puts it at the top).
  FILE_NAME_ONLY_FEED_ENABLED: Joi.boolean().default(true),
  FILE_NAME_ONLY_FEED_PRIORITY: Joi.number().default(1),
  // Slack-migration attachment content. OFF by default: migrated attachments are fed
  // METADATA-ONLY (name/mime/size/permissions with empty chunks), so a bulk import skips
  // the GCS download + parse/OCR/embed entirely and files are still searchable by name.
  // Set to true to restore full-content feeds for migrated attachments. Only consulted on
  // the Slack migration paths — live uploads and KB/collections are unaffected.
  FILE_CONTENT_ENABLED: Joi.boolean().default(false),
  // Staging on the LOCAL filesystem (a tmp folder in the container). Single-pod only.
  DOCLING_ASYNC_STORAGE_ROOT: Joi.string().default('/tmp/docling-async'),
  DOCLING_KEEP_TEMP_RESULTS: Joi.boolean().default(false),
  // Submit (OCR wrapper) concurrency permits + leases
  DOCLING_ASYNC_SUBMIT_PERMITS: Joi.number().default(16),
  DOCLING_ASYNC_SUBMIT_PERMIT_LEASE_TTL_MS: Joi.number().default(21600000),
  // Redis results stream + consumer group (wrapper publishes to docling:results)
  DOCLING_RESULTS_STREAM: Joi.string().default('docling:results'),
  DOCLING_RESULT_KEY_PREFIX: Joi.string().default('docling:result'),
  DOCLING_SCHEDULER_RESULT_GROUP: Joi.string().default('xyne-spaces-scheduler'),
  DOCLING_RESULT_READ_COUNT: Joi.number().default(2),
  DOCLING_RESULT_BLOCK_MS: Joi.number().default(5000),
  DOCLING_RESULT_MIN_IDLE_MS: Joi.number().default(600000),
  // Dynamic runtime-config hash (permits/concurrency tuning without redeploy)
  DOCLING_RUNTIME_CONFIG_KEY: Joi.string().default('docling:runtime-config'),
  DOCLING_RUNTIME_CONFIG_POLL_MS: Joi.number().default(300000),
  // OCR wrapper service (submitter POSTs parts to /process_async here)
  DOCLING_SERVICE_URL: Joi.string().uri().default('http://localhost:8000'),
  DOCLING_ASYNC_SUBMIT_RETRIES: Joi.number().default(5),
  DOCLING_ASYNC_SUBMIT_RETRY_DELAY_MS: Joi.number().default(1000),
  DOCLING_ASYNC_SUBMIT_TIMEOUT_MS: Joi.number().default(120000),
  // ── Multi-engine PDF fallback ladder (sync processWithFallback) ────────────
  // Env names kept identical to xyne-search to avoid cross-repo confusion.
  // Hard reject PDFs over this page count before any engine runs.
  MAX_PDF_PAGE_COUNT: Joi.number().integer().positive().default(1000),
  // When true, the fallback ladder fails on the first engine's error (no degrade).
  PDF_PROCESSING_DISABLE_FALLBACKS: Joi.boolean().default(false),
  // LightOnOCR synchronous fallback engine (the Mode B OCR step) — calls the
  // wrapper's /process endpoint. Enabled when a URL is set. LightOnOCR is the
  // single OCR engine (no Paddle): the fallback retries the same model
  // synchronously before degrading to PdfJs.
  PDF_LIGHTONOCR_SYNC_URL: Joi.string().allow('').default(''),
  PDF_LIGHTONOCR_SYNC_TIMEOUT_MS: Joi.number().default(600000),
  // xyne-spaces-only: when the async OCR scheduler exhausts a file, degrade to
  // the sync ladder instead of dropping it. (No xyne-search equivalent.)
  PDF_ASYNC_SYNC_FALLBACK_ENABLED: Joi.boolean().default(true),
  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().integer().min(1).max(65535).default(6379),
  REDIS_PASSWORD: Joi.string().allow('').default(''),
  REDIS_TLS: Joi.boolean().default(false),
  REDIS_IAM_AUTH: Joi.boolean().default(false),
  REDIS_TLS_CA: Joi.string().allow('').default(''),
  DATA_SOURCE_ALLOW_PRIVATE_HOSTS: Joi.boolean().default(false),
  // 'shadow' records what archive inspection would refuse without blocking it;
  // 'enforce' blocks it. Start in shadow, switch to enforce once the logs are clean.
  UPLOAD_ARCHIVE_SCREENING: Joi.string().valid('shadow', 'enforce').default('shadow'),
  SDK_API_ENABLED: Joi.boolean().default(false),
  // Continuous CPU + heap profiling pushed to Grafana Pyroscope. Off by default;
  // needs PYROSCOPE_SERVER_ADDRESS (e.g. http://localhost:4040) to do anything.
  PYROSCOPE_ENABLED: Joi.boolean().default(false),
  PYROSCOPE_SERVER_ADDRESS: Joi.string().allow('').default(''),
  PYROSCOPE_FLUSH_INTERVAL_MS: Joi.number().integer().min(1000).default(60000),

  DEEP_RESEARCH_BASE_URL: Joi.string().allow('').default(''),

  // ── Keys previously read straight from process.env ──
  ENABLE_DEV_AUTH: Joi.boolean().empty('').default(false),
  ENABLE_ORG_CREATION: Joi.boolean().empty('').default(false),
  ALLOWED_REDIRECT_ORIGINS: Joi.string().allow('').default(''),
  DEFAULT_ADMIN_EMAIL: Joi.string().allow('').default(''),
  TEST_AUTH_EMAIL: Joi.string().empty('').default('test-user@xyne-test.local'),
  TEST_AUTH_NAME: Joi.string().empty('').default('Test User'),
  API_BASE_URL: Joi.string().allow('').default(''),
  APP_JWT_KEY: Joi.string().allow('').default(''),
  SUDO_QUERY_TOKEN: Joi.string().allow('').default(''),
  GOOGLE_IOS_CLIENT_ID: Joi.string().allow('').default(''),
  GOOGLE_REDIRECT_URI: Joi.string().allow('').default(''),
  GOOGLE_CLOUD_PROJECT_ID: Joi.string().allow('').default(''),
  GOOGLE_PUBSUB_TOPIC: Joi.string().allow('').default(''),
  GOOGLE_PUBSUB_SERVICE_ACCOUNT_BASE64: Joi.string().allow('').default(''),
  GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT_EMAIL: Joi.string().allow('').default(''),
  GOOGLE_PUBSUB_PUSH_SUBSCRIPTION: Joi.string().allow('').default(''),
  // push: Pub/Sub POSTs to the public webhook. pull: a worker reads the subscription
  // over an outbound StreamingPull connection (no public endpoint needed).
  // poll: a worker reads each mailbox's history on an interval; no Pub/Sub at all.
  GOOGLE_PUBSUB_DELIVERY_MODE: Joi.string().empty('').valid('push', 'pull', 'poll').default('push'),
  GMAIL_POLL_INTERVAL_SECONDS: Joi.number().integer().empty('').min(10).max(3600).default(30),
  // Mailboxes one poll worker syncs at a time.
  GMAIL_POLL_CONCURRENCY: Joi.number().integer().empty('').min(1).max(50).default(5),
  // Pull subscription name; empty means gmail-google-shared-<env>-pull.
  GOOGLE_PUBSUB_PULL_SUBSCRIPTION: Joi.string().allow('').default(''),
  // Optional dead-letter topic for the pull subscription (short name or full path).
  GOOGLE_PUBSUB_DEAD_LETTER_TOPIC: Joi.string().allow('').default(''),
  GOOGLE_PUBSUB_MAX_DELIVERY_ATTEMPTS: Joi.number().integer().min(5).max(100).default(10),
  // Messages one subscriber holds unacked at a time.
  GOOGLE_PUBSUB_PULL_MAX_MESSAGES: Joi.number().integer().min(1).max(1000).default(16),
  // Notion OAuth app for "Import my Notion" (Migrations → Notion). Unset: that button reports
  // "not set up"; the integration-token import works without it.
  NOTION_CLIENT_ID: Joi.string().allow('').default(''),
  NOTION_CLIENT_SECRET: Joi.string().allow('').default(''),
  NOTION_REDIRECT_URI: Joi.string().uri().allow('').default(''),
  MICROSOFT_CLIENT_ID: Joi.string().allow('').default(''),
  MICROSOFT_CLIENT_SECRET: Joi.string().allow('').default(''),
  MICROSOFT_TENANT_ID: Joi.string().allow('').default(''),
  MICROSOFT_CALENDAR_SUBSCRIPTION_TTL_MINUTES: Joi.string().allow('').default(''), // validated by the subscription service
  ENABLE_VESPA_WORKER: Joi.boolean().empty('').default(false),
  ENABLE_VESPA_FILE_WORKER: Joi.boolean().empty('').default(false),
  ENABLE_PROACTIVE_NUDGE_WORKER: Joi.boolean().empty('').default(false),
  ENABLE_USER_ACTIVITY_EVENTS: Joi.boolean().empty('').default(false),
  ENABLE_CALL_VALIDATION_WORKER: Joi.boolean().empty('').default(false),
  ENABLE_NOTIFICATION_PRODUCER: Joi.boolean().empty('').default(false),
  GMAIL_WATCH_RENEWAL_CRON: Joi.string().empty('').default('0 3 * * *'),
  CALENDAR_RENEWAL_CRON: Joi.string().empty('').default('0 2 * * *'),
  VESPA_NAMESPACE: Joi.string().empty('').default('namespace'),
  CLUSTER: Joi.string().empty('').default('my_content'),
  VESPA_PAGE_SIZE: Joi.number().integer().empty('').default(10),
  VESPA_DEBUG_MODE: Joi.boolean().empty('').default(false),
  VESPA_MAX_RETRY_ATTEMPTS: Joi.number().integer().empty('').default(3),
  VESPA_RETRY_DELAY: Joi.number().integer().empty('').default(1000),
  VESPA_FEED_TIMEOUT_MS: Joi.number().integer().empty('').default(180000),
  VESPA_BACKFILL_AGE_DAYS: Joi.number().empty('').default(365),
  VESPA_FILE_QUEUE_NAME: Joi.string().empty('').default('vespa-files'),
  VESPA_WORKER_QUEUE_NAME: Joi.string().empty('').default('vespa-ingestion'),
  VESPA_BACKFILL_QUEUE_NAMES: Joi.string().empty('').default('vespa-backfill-normal,vespa-backfill-file'),
  VESPA_BACKFILL_FILE_QUEUE_NAME: Joi.string().empty('').default('vespa-backfill-file'),
  VESPA_FILE_WORKER_CONCURRENCY: Joi.number().integer().min(1).empty('').default(1),
  // The indexing orchestrator (packages/orchestrator) indexes messages instead of the Vespa worker's mapper: the
  // worker hands each message job to it, and this process also runs its lane for the worker's queue (live or backfill).
  ORCHESTRATOR_ENABLED: Joi.boolean().empty('').default(false),
  // The orchestrator lanes this process serves, comma separated (live, live-files, backfill, backfill-files), or `none`
  // for a Vespa worker that only hands its jobs off; an orchestrator-only pod runs no Vespa worker and names its lanes.
  // Unset: the lanes of the Vespa workers this process runs.
  ORCHESTRATOR_LANES: Joi.string()
    .pattern(/^(none|(live|live-files|backfill|backfill-files)(,(live|live-files|backfill|backfill-files))*)$/)
    .empty(''),
  // Jobs each orchestrator lane runs at once in this process: one number for every lane (e.g. 4), or per lane
  // (e.g. live=4,live-files=2; a lane left out runs 1). Default 1, which keeps one document's jobs in order.
  ORCHESTRATOR_CONCURRENCY: Joi.string()
    .pattern(/^([1-9]\d*|(live|live-files|backfill|backfill-files)=[1-9]\d*(,(live|live-files|backfill|backfill-files)=[1-9]\d*)*)$/)
    .empty(''),
  // The Vespa gateway's key version: documents carrying sealed values are re-sealed to it before they are written.
  // Unset, such a document is not written.
  VESPA_GATEWAY_TRANSIT_KEY_VERSION: Joi.number().integer().min(1).empty(''),
  // Jobs one Vespa worker runs at once; raise it on the backfill worker.
  VESPA_WORKER_CONCURRENCY: Joi.number().integer().min(1).empty('').default(1),
  // Backfill worker only: just the thread's newest message fans thread fields out to the rest.
  VESPA_BACKFILL_WORKER_FANOUT_LAST_MESSAGE_ONLY: Joi.boolean().empty('').default(false),
  ZERO_UPSTREAM_DB: Joi.string().allow('').default(''),
  ZERO_MAX_REQUESTS: Joi.number().integer().empty('').default(300),
  ZERO_REQUEST_WINDOW: Joi.number().integer().empty('').default(60),
  // true: the new rate limits (middleware/rateLimiters.ts) block. false: they only log, and only the earlier limits block.
  NEW_RATE_LIMIT_ENFORCE: Joi.boolean().empty('').default(false),
  ALERT_BLACKLISTED_LABELS: Joi.string().allow('').default(''),
  SNS_BLACKLISTED_LABELS: Joi.string().allow('').default(''),
  NOTIFICATION_TRACE_USER_IDS: Joi.string().allow('').default(''),
  LOTUS_OWN_MESSAGE_PREFETCH_ENABLED: Joi.boolean().empty('').default(false),
  RELEASE_AUTOSTUB_MISSING_TICKETS: Joi.string().allow('').default(''),
  SOFFICE_PATH: Joi.string().empty('').default('soffice'),
  SOFFICE_MAX_CONCURRENCY: Joi.number().integer().min(1).empty('').default(3),
  STAGE_ETA_DEADLINE_BATCH_SIZE: Joi.number().integer().empty('').default(15),
  STAGE_ETA_DEADLINE_BATCH_SLEEP_MS: Joi.number().integer().empty('').default(1000),
  LANGFUSE_PROMPT_CACHE_TTL: Joi.number().empty('').default(300), // seconds
  LITELLM_FAST_MODEL: Joi.string().allow('').default(''),
  LITELLM_BEST_MODEL: Joi.string().allow('').default(''),
  IMAGE_DESCRIPTION_MODEL: Joi.string().allow('').default(''),
  OPENAI_API_BASE: Joi.string().allow('').default(''),
  OPENAI_API_KEY: Joi.string().allow('').default(''),
  DOCLING_TEMP_RESULTS_DIR: Joi.string().allow('').default(''),
  DOCLING_WRAPPER_GLOBAL_ACTIVE_KEY: Joi.string().empty('').default('docling:async:global:active'),
  QPDF_TIMEOUT_MS: Joi.string().allow('').default(''), // validated by pdfProcessor
  CLAW_DEBUG_PROXY_TIMEOUT_MS: Joi.string().allow('').default(''), // validated by clawAgentService
  CONFLUENCE_IMPORT_ACTOR_USER_ID: Joi.string().allow('').default(''),
  JIRA_MIGRATION_UNRESOLVED_USERS_PATH: Joi.string().allow('').default(''),
  MESSAGE_CLASSIFICATION_DEBOUNCE_MS: Joi.number().integer().empty('').default(10 * 60_000),
  MESSAGE_CLASSIFICATION_DM_CONTEXT: Joi.number().integer().empty('').default(5),
  MESSAGE_CLASSIFICATION_MIN_NEW_MESSAGES: Joi.number().integer().empty('').default(3),
  MESSAGE_CLASSIFICATION_MIN_THREAD_SIZE: Joi.number().integer().empty('').default(1),
  RETRY_ATTEMPTS: Joi.number().integer().min(1).empty('').default(3),
  RETRY_BASE_DELAY_MS: Joi.number().integer().min(1).empty('').default(200),
  RETRY_MAX_DELAY_MS: Joi.number().integer().min(1).empty('').default(5_000),
  CONNECT_RETRY_MAX_DELAY_MS: Joi.number().integer().min(1).empty('').default(30_000),
}).unknown();

// Build-time defaults (env-override.ts, which a deployment's build may replace) fill only variables the pod
// leaves unset.
for (const [k, v] of Object.entries(envDefaultOverrides)) if (process.env[k] === undefined) process.env[k] = String(v);

const { error, value: envVars } = envSchema.validate({ ...process.env, ...getKmsSecrets() });

if (error) {
  throw new Error(`Config validation error: ${error.message}`);
}

/**
 * With ENABLE_DB_ENCRYPTION on, every pod running backend code (the API and each worker) calls the encryption
 * service, signed with its own key: a missing key, or one that is not EC P-256, stops the boot here, instead
 * of failing every encryption call later.
 */
function checkEncryptionSigningKey(): void {
  if (envVars.ENABLE_DB_ENCRYPTION !== true) return;
  const pem = String(envVars.SERVICE_SIGNING_KEY ?? '').replace(/\\n/g, '\n').trim();
  if (!pem) {
    throw new Error('Config validation error: SERVICE_SIGNING_KEY is required when ENABLE_DB_ENCRYPTION is true (this pod signs its encryption service calls with it)');
  }
  let key: ReturnType<typeof createPrivateKey>;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new Error('Config validation error: SERVICE_SIGNING_KEY is not a PEM private key');
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Config validation error: SERVICE_SIGNING_KEY must be an EC P-256 key');
  }
}
checkEncryptionSigningKey();

/** SUPERPOSITION_DEFAULTS as a key -> value map; a malformed value stops the boot. */
function parseSuperpositionDefaults(raw: string): Readonly<Record<string, unknown>> {
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Config validation error: SUPERPOSITION_DEFAULTS is not valid JSON (${(e as Error).message})`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Config validation error: SUPERPOSITION_DEFAULTS must be a JSON object of key -> value');
  }
  return parsed as Record<string, unknown>;
}

const allowedEmailEntries = (envVars.ALLOWED_EMAIL_DOMAINS as string)
  .split(',')
  .map((entry) => entry.trim().toLowerCase().replace(/^@/, ''))
  .filter(Boolean);

export const config = {
  env: envVars.NODE_ENV,
  isTestEnv: envVars.NODE_ENV === 'test',
  isSandboxTestMode: envVars.SANDBOX_TEST_MODE === true,
  orgMemberLimit: (envVars.ORG_MEMBER_LIMIT as number | null) ?? null,
  // ALLOWED_EMAIL_DOMAINS mixes domains ("xyz.com") and full addresses ("someone@abc.com").
  allowedEmailDomains: allowedEmailEntries.filter((entry) => !entry.includes('@')),
  allowedEmails: allowedEmailEntries.filter((entry) => entry.includes('@')),
  research_agent_url: envVars.RESEARCH_AGENT_URL,
  bitbot_base_url: envVars.BITBOT_BASE_URL,
  pythonAgentUrl: envVars.PYTHON_AGENT_URL as string,
  nx_graph_server_url: envVars.NX_GRAPH_SERVER_URL,
  nx_graph_server_urls: envVars.NX_GRAPH_SERVER_URLS
    ? envVars.NX_GRAPH_SERVER_URLS.split(',').map((url: string) => url.trim())
    : [envVars.NX_GRAPH_SERVER_URL],
  research_agent_api_key: envVars.RESEARCH_AGENT_API_KEY,
  use_mock_analysis: envVars.USE_MOCK_ANALYSIS,
  use_mock_build: envVars.USE_MOCK_BUILD,
  // Email of the Digital Twin app's bot user (empty = twin delivery disabled).
  digitalTwinAppEmail: envVars.DIGITAL_TWIN_APP_EMAIL as string,
  port: envVars.PORT,
  host: envVars.HOST,
  cors: {
    // The CORS allow-list (CORS_ORIGIN) plus the app's own frontend origin
    // (FRONTEND_URL). The frontend is always a legitimate client for both HTTP and
    // WebSockets, so it is accepted even when CORS_ORIGIN does not list it — e.g.
    // when the frontend and API share a host and never needed a CORS entry.
    origin: (() => {
      const list = envVars.CORS_ORIGIN.split(',')
        .map((origin: string) => origin.trim())
        .filter(Boolean);
      try {
        const own = new URL(envVars.FRONTEND_URL as string).origin;
        if (own && !list.includes(own)) list.push(own);
      } catch { /* FRONTEND_URL unset or not a URL: nothing to add */ }
      return list;
    })(),
    allowedMediaOrigins: envVars.ALLOWED_MEDIA_ORIGINS.split(',')
      .map((origin: string) => origin.trim())
      .filter(Boolean),
  },
  rateLimit: {
    windowMs: envVars.RATE_LIMIT_WINDOW_MS,
    max: envVars.RATE_LIMIT_MAX_REQUESTS,
    enforceNew: envVars.NEW_RATE_LIMIT_ENFORCE as boolean,
  },
  logging: {
    level: envVars.LOG_LEVEL,
    fluent: {
      enabled: envVars.LOG_FLUENT_ENABLED,
      host: envVars.LOG_FLUENT_HOST,
      port: envVars.LOG_FLUENT_PORT,
    },
    logUserSessionChanges: envVars.LOG_USER_SESSION_CHANGES,
  },
  database: {
    url: envVars.DATABASE_URL,
    readReplicaPoolUrl: envVars.DATABASE_READ_REPLICA_POOL_URL,
  },
  sdk: {
    /** Was the master switch for mounting /api/sdk. No route is mounted now, so nothing reads it. */
    enabled: envVars.SDK_API_ENABLED,
    /**
     * Development escape hatch: run reads against the primary pool when no read
     * replica is configured. Tied to `NODE_ENV` rather than its own flag — the
     * replica exists to keep SDK read traffic off the write path, and that
     * matters precisely in production, so there is nothing a separate switch
     * would let a deployment opt out of that `NODE_ENV` does not already decide.
     */
    allowPrimaryForReads: envVars.NODE_ENV !== 'production',
  },
  commonDatabase: {
    url: envVars.COMMON_DATABASE_URL,
    poolSize: envVars.COMMON_DATABASE_POOL_SIZE,
    poolTimeoutSeconds: envVars.COMMON_DATABASE_POOL_TIMEOUT_SECONDS,
    ticketSequenceEnabled: envVars.ENABLE_COMMON_DB_TICKET_SEQUENCE,
  },
  workflow: {
    defaultModelId: envVars.DEFAULT_MODEL_ID,
    defaultModelName: envVars.DEFAULT_MODEL_NAME,
  },
  defaultWorkspaceId: envVars.DEFAULT_WORKSPACE_ID,
  fileStorage: {
    provider: envVars.STORAGE_PROVIDER,
  },
  s3: {
    region: envVars.AWS_REGION,
    accessKeyId: envVars.AWS_ACCESS_KEY_ID,
    secretAccessKey: envVars.AWS_SECRET_ACCESS_KEY,
    bucketName: envVars.S3_BUCKET_NAME,
    endpoint: envVars.S3_ENDPOINT,
  },
  azure: {
    accountName: envVars.AZURE_STORAGE_ACCOUNT,
    containerName: envVars.AZURE_STORAGE_CONTAINER,
    endpoint: envVars.AZURE_STORAGE_ENDPOINT,
    connectionString: envVars.AZURE_STORAGE_CONNECTION_STRING,
    sasToken: envVars.AZURE_STORAGE_SAS_TOKEN,
  },
  llm: {
    litellmApiKey: envVars.LITELLM_API_KEY,
    litellmBaseUrl: envVars.LITELLM_BASE_URL,
    litellmModel: envVars.ACTIVITY_CLASSIFICATION_MODEL,
    requestTimeoutMs: envVars.LLM_REQUEST_TIMEOUT_MS,
    teamIntelligenceRequestTimeoutMs: envVars.TEAM_INTELLIGENCE_LLM_REQUEST_TIMEOUT_MS,
    fastModel: envVars.LITELLM_FAST_MODEL as string,
    bestModel: envVars.LITELLM_BEST_MODEL as string,
    imageDescriptionModel: envVars.IMAGE_DESCRIPTION_MODEL as string,
    openaiApiBase: envVars.OPENAI_API_BASE as string,
    openaiApiKey: envVars.OPENAI_API_KEY as string,
    // Call-specific LiteLLM config (falls back to main litellm if not set)
    callLitellmApiKey: envVars.CALL_LITELLM_API_KEY || envVars.LITELLM_API_KEY,
    callLitellmModel: envVars.CALL_LITELLM_MODEL,
    // Fast (default) and thinking model tiers; both fall back to CALL_LITELLM_MODEL.
    callRecordingFastLitellmModel:
      envVars.CALL_RECORDING_FAST_LITELLM_MODEL || envVars.CALL_LITELLM_MODEL,
    callRecordingThinkingLitellmModel:
      envVars.CALL_RECORDING_THINKING_LITELLM_MODEL || envVars.CALL_LITELLM_MODEL,
  },
  callAi: {
    useClawAgent: envVars.CALL_AI_USE_CLAW_AGENT as boolean,
  },
  activityClassification: {
    litellmApiKey: envVars.ACTIVITY_CLASSIFICATION_LITELLM_API_KEY,
    model: envVars.ACTIVITY_CLASSIFICATION_MODEL,
    maxRetries: envVars.ACTIVITY_CLASSIFICATION_MAX_RETRIES,
  },
  langfuse: {
    baseUrl: envVars.LANGFUSE_BASE_URL,
    publicKey: envVars.LANGFUSE_PUBLIC_KEY,
    secretKey: envVars.LANGFUSE_SECRET_KEY,
    promptCacheTtlSeconds: envVars.LANGFUSE_PROMPT_CACHE_TTL as number,
  },
  migrationEncryption: {
    keys: envVars.MIGRATION_ENC_KEYS,
    activeKeyId: envVars.MIGRATION_ENC_ACTIVE,
  },
  runSlackMigrationWorkers: envVars.RUN_SLACK_MIGRATION_WORKERS,
  connectQueryEnabledCanvas: envVars.CONNECT_QUERY_ENABLED_CANVAS as boolean,
  slackMigration: {
    ingestConcurrency: envVars.MIGRATION_INGEST_CONCURRENCY, // RESTART-required (Bull concurrency bound at .process())
    workerProcesses: envVars.MIGRATION_WORKER_PROCESSES,     // RESTART-required (fork count at boot)
    ingestControlEnabled: envVars.MIGRATION_INGEST_CONTROL, // gate for the start/stop-ingestion routes + dashboard button
    appCreatorEmail: envVars.MIGRATION_APP_CREATOR_EMAIL, // createdBy for migrated bot/app rows
  },
  gcs: {
    projectId: envVars.GCS_PROJECT_ID,
    bucketName: envVars.GCS_BUCKET_NAME,
    migrationBucketName: envVars.MIGRATION_GCS_BUCKET,
    canvasBucketName: envVars.GCS_CANVAS_BUCKET_NAME,
    canvasVersionsBucketName: envVars.GCS_CANVAS_VERSIONS_BUCKET_NAME as string,
    docsBucketName: envVars.GCS_DOCS_BUCKET_NAME,
    sessionRecordingBucketName: envVars.GCS_SESSION_RECORDING_BUCKET_NAME,
    maxFileSizeMB: envVars.GCS_MAX_FILE_SIZE_MB,
    fakeGcsHost: envVars.FAKE_GCS_HOST,
    transcriptionBucketName: envVars.TRANSCRIPTION_BUCKET_NAME,
  },
  enableExternalSourceRegistration: envVars.ENABLE_EXTERNAL_SOURCE_REGISTRATION,
  enableScheduledMessageWorker: envVars.ENABLE_SCHEDULED_MESSAGE_WORKER,
  enableStageEtaDeadlineWorker: envVars.ENABLE_STAGE_ETA_DEADLINE_WORKER,
  enableEtaDeadlineWorker: envVars.ENABLE_ETA_DEADLINE_WORKER,
  enableAutomationWorker: envVars.ENABLE_AUTOMATION_WORKER,
  enableDelayedMessageWorker: envVars.ENABLE_DELAYED_MESSAGE_WORKER,
  enableEmailFetchWorker: envVars.ENABLE_EMAIL_FETCH_WORKER,
  enableGmailPullWorker: envVars.ENABLE_GMAIL_PULL_WORKER as boolean,
  enableGmailPollWorker: envVars.ENABLE_GMAIL_POLL_WORKER as boolean,
  enableCalendarSyncWorker: envVars.ENABLE_CALENDAR_SYNC_WORKER,
  enableSocialMediaSyncWorker: envVars.ENABLE_SOCIAL_MEDIA_SYNC_WORKER,
  enableXStreamWorker: envVars.ENABLE_X_STREAM_WORKER as boolean,
  X_API_BASE: envVars.X_API_BASE as string,
  X_AUTHORIZE_URL: envVars.X_AUTHORIZE_URL as string,
  deskTicketDebug: envVars.DESK_TICKET_DEBUG as boolean,
  enableEmailClassificationWorker: envVars.ENABLE_EMAIL_CLASSIFICATION_WORKER,
  // Radar execution engine. Two switches: enqueue on message insert, and run
  // the drain worker. A gated window always goes to the parser and a valid
  // transition is always applied — there is no separate dry-run mode.
  radar: {
    enabled: envVars.ENABLE_RADAR_EXECUTION as boolean,
    // Required once radar is enabled — a blank model throws at parse time.
    parserModel: envVars.RADAR_PARSER_MODEL as string,
    // At concurrency 1 this is the drain's maximum stall, not just one call's.
    parserTimeoutMs: envVars.RADAR_PARSER_TIMEOUT_MS as number,
    // Blank falls back to the shared LITELLM_API_KEY. A dedicated key keeps
    // radar's rate limit and spend off the quota other features draw on.
    litellmApiKey: envVars.RADAR_EXECUTION_LITELLM_API_KEY as string,
    maxWindowMessages: envVars.RADAR_MAX_WINDOW_MESSAGES as number,
    contextMessages: envVars.RADAR_CONTEXT_MESSAGES as number,
    // Open items grow with a thread's life and every parse carries all of
    // them, so an ownerless item nobody resolves would sit in the prompt
    // forever.
    maxOpenItems: envVars.RADAR_MAX_OPEN_ITEMS as number,
    debounceMs: envVars.RADAR_DEBOUNCE_MS as number,
    dmDebounceMs: envVars.RADAR_DM_DEBOUNCE_MS as number,
    maxConsecutiveFailures: envVars.RADAR_MAX_CONSECUTIVE_FAILURES as number,
    maxMessageTextChars: envVars.RADAR_MAX_MESSAGE_TEXT_CHARS as number,
    rateLimitMaxRetries: envVars.RADAR_RATE_LIMIT_MAX_RETRIES as number,
    bootstrapLookbackMinutes: envVars.RADAR_BOOTSTRAP_LOOKBACK_MINUTES as number,
    workerConcurrency: envVars.RADAR_EXECUTION_WORKER_CONCURRENCY as number,
    // execution_run_logs is the fastest-growing table here — one row per
    // drain pass, carrying full LLM payloads. Swept on a timer by the worker.
    runLogRetentionDays: envVars.RADAR_RUN_LOG_RETENTION_DAYS as number,
    // A create Jev rates at or above the threshold as the same ask as an open
    // item is sent back to the parser once. Tuned on jev-trained, where a
    // labelled set scored duplicates >= 0.84 and distinct asks <= 0.66 —
    // re-tune when JEV_MODEL changes.
    dedupEnabled: envVars.ENABLE_RADAR_DEDUP as boolean,
    dedupThreshold: envVars.RADAR_DEDUP_THRESHOLD as number,
    dedupTimeoutMs: envVars.RADAR_DEDUP_TIMEOUT_MS as number,
  },
  enableTeamIntelligenceWorker: envVars.ENABLE_TEAM_INTELLIGENCE_WORKER,
  teamIntelligence: {
    model: envVars.TEAM_INTELLIGENCE_LLM_MODEL as string,
    userJobConcurrency: envVars.TEAM_INTELLIGENCE_USER_JOB_CONCURRENCY as number,
    teamJobConcurrency: envVars.TEAM_INTELLIGENCE_TEAM_JOB_CONCURRENCY as number,
    orgJobConcurrency: envVars.TEAM_INTELLIGENCE_ORG_JOB_CONCURRENCY as number,
    llmGlobalConcurrency: envVars.TEAM_INTELLIGENCE_LLM_GLOBAL_CONCURRENCY as number,
    sectionConcurrency: envVars.TEAM_INTELLIGENCE_SECTION_CONCURRENCY as string,
    userSectionConcurrency: envVars.TEAM_INTELLIGENCE_USER_SECTION_CONCURRENCY as string,
    teamSectionConcurrency: envVars.TEAM_INTELLIGENCE_TEAM_SECTION_CONCURRENCY as string,
    orgSectionConcurrency: envVars.TEAM_INTELLIGENCE_ORG_SECTION_CONCURRENCY as string,
  },
  enableTagGenerationPipeline: envVars.ENABLE_TAG_GENERATION_PIPELINE,
  tagGenerationConcurrency: envVars.TAG_GENERATION_CONCURRENCY as number,
  tagGenerationLlmTimeoutMs: envVars.TAG_GENERATION_LLM_TIMEOUT_MS as number,
  enableStitchWorker: envVars.ENABLE_STITCH_WORKER,
  enableVideoRenditionWorker: envVars.ENABLE_VIDEO_RENDITION_WORKER as boolean,
  videoRenditionEnabled: envVars.VIDEO_RENDITION_ENABLED as boolean,
  videoRenditionOnUpload: envVars.VIDEO_RENDITION_ON_UPLOAD as boolean,
  enableCallTranscriptionWorker: envVars.ENABLE_CALL_TRANSCRIPTION_WORKER,
  enableProactivityWorker: envVars.ENABLE_PROACTIVITY_WORKER,
  // AI provisioning is removed; Claw's spaces sync (clawSpacesSyncClient) still uses these two.
  aiProvisioning: {
    xyneClawAuthInternalUrl: envVars.XYNE_CLAW_AUTH_INTERNAL_URL as string,
    requestTimeoutMs: envVars.AI_PROVISIONING_REQUEST_TIMEOUT_MS as number,
  },
  backendUrl: envVars.BACKEND_URL,
  slackBotToken: envVars.SLACK_BOT_TOKEN,
  slackFrontendUrl: envVars.SLACK_FRONTEND_URL,
  frontendUrl: envVars.FRONTEND_URL,
  followHeaderRedirection: envVars.FOLLOW_HEADER_REDIRECTION,
  trustedOriginalHostDomains: envVars.TRUSTED_ORIGINAL_HOST_DOMAINS.split(',')
    .map((domain: string) => domain.trim().toLowerCase())
    .filter(Boolean),
  internalAppHosts: (envVars.INTERNAL_APP_HOSTS as string).split(',')
    .map((host: string) => host.trim().toLowerCase())
    .filter(Boolean),
  orgEmailDomain: (envVars.ORG_EMAIL_DOMAIN as string).trim().toLowerCase(),
  googleAuthRedirectUri: envVars.GOOGLE_AUTH_REDIRECT_URI as string,
  microsoftAuthRedirectUri: envVars.MICROSOFT_AUTH_REDIRECT_URI as string,
  externalCallInviteBaseUrl: envVars.EXTERNAL_CALL_INVITE_BASE_URL,
  META_APP_ID: envVars.META_APP_ID as string,
  META_APP_SECRET: envVars.META_APP_SECRET as string,
  META_WEBHOOK_VERIFY_TOKEN: envVars.META_WEBHOOK_VERIFY_TOKEN as string,
  META_IG_APP_ID: envVars.META_IG_APP_ID as string,
  META_IG_APP_SECRET: envVars.META_IG_APP_SECRET as string,
  META_IG_REDIRECT_URI: envVars.META_IG_REDIRECT_URI as string,
  enableInstagramTokenRefreshWorker: envVars.ENABLE_INSTAGRAM_REFRESH_WORKER as boolean,
  slackSigningSecret: envVars.SLACK_SIGNING_SECRET,
  slackMigrationApprovals: envVars.SLACK_MIGRATION_APPROVALS
    ? envVars.SLACK_MIGRATION_APPROVALS.split(',')
        .map((id: string) => id.trim())
        .filter(Boolean)
    : [],
  slackIgnoredBotIds: envVars.SLACK_IGNORED_BOT_IDS
    ? envVars.SLACK_IGNORED_BOT_IDS.split(',')
        .map((id: string) => id.trim())
        .filter(Boolean)
    : [],
  slackMigrationFinalMessage: envVars.SLACK_MIGRATION_FINAL_MESSAGE
    ? Buffer.from(envVars.SLACK_MIGRATION_FINAL_MESSAGE, 'base64').toString('utf-8')
    : '',
  slackMigrationLogChannelId: envVars.SLACK_MIGRATION_LOG_CHANNEL_ID,
  slackMigrationCreatorEmail: envVars.SLACK_MIGRATION_CREATOR_EMAIL as string,
  autoSyncSlackChannel: {
    enabled: envVars.ENABLE_SLACK_MIGRATION_WORKER,
    sheetId: envVars.MIGRATION_SHEET_ID,
    sheetsRefreshToken: envVars.MIGRATION_SHEETS_REFRESH_TOKEN,
    concurrency: envVars.SLACK_MIGRATION_CONCURRENCY as number,
    syncCron: envVars.SLACK_MIGRATION_SYNC_CRON as string,
    cleanupCron: envVars.SLACK_MIGRATION_CLEANUP_CRON as string,
  },
  syncDm: {
    concurrency: envVars.SYNC_DM_CONCURRENCY as number,
    logChannelId: envVars.SYNC_DM_LOG_CHANNEL as string,
  },
  slackMigrationNotificationsEnabled: envVars.SLACK_MIGRATION_NOTIFICATIONS_ENABLED,
  migrationSlackBotConfigs: envVars.MIGRATION_SLACK_BOT_CONFIGS as string,
  sam: {
    baseUrl: envVars.SAM_BASE_URL,
    apiKey: envVars.SAM_API_KEY,
  },
  livekit: {
    // Ciphertext, only passed on, with the egress gateway; the plain pair without it (sendLivekit).
    apiKey: envVars.LIVEKIT_API_KEY,
    apiSecret: envVars.LIVEKIT_API_SECRET,
    webhookApiKey: envVars.LIVEKIT_WEBHOOK_API_KEY,
    webhookApiSecret: envVars.LIVEKIT_WEBHOOK_API_SECRET,
    url: envVars.LIVEKIT_URL,
    clientUrl: envVars.LIVEKIT_CLIENT_URL,
    serverUrl: envVars.LIVEKIT_SERVER_URL,
    e2eeMasterKey: envVars.CALL_E2EE_MASTER_KEY as string,
    e2eeMasterKeyVersion: envVars.CALL_E2EE_MASTER_KEY_VERSION as number,
    e2eePreviousMasterKeys: (envVars.CALL_E2EE_PREVIOUS_MASTER_KEYS
      ? JSON.parse(envVars.CALL_E2EE_PREVIOUS_MASTER_KEYS as string)
      : {}) as Record<string, string>,
    e2eeKeySource: envVars.CALL_E2EE_KEY_SOURCE as 'derived' | 'encryption-service',
  },
  callRecording: {
    retentionDays: envVars.CALL_RECORDING_RETENTION_DAYS,
    segmentEncryption: envVars.CALL_RECORDING_SEGMENT_ENCRYPTION as boolean,
    stitchClientKey: envVars.SERVICE_ENCRYPTION_KEY as string,
    proxyServerKeys: envVars.CALL_RECORDING_PROXY_SERVER_KEYS as string,
  },
  screenRecording: {
    retentionDays: envVars.SCREEN_RECORDING_RETENTION_DAYS,
  },
  fcm: {
    projectId: envVars.FCM_PROJECT_ID,
    serviceAccountBase64: envVars.FCM_SERVICE_ACCOUNT_BASE64,
  },
  apns: {
    keyId: envVars.APNS_KEY_ID,
    teamId: envVars.APNS_TEAM_ID,
    bundleId: envVars.APNS_BUNDLE_ID,
    p8Base64: envVars.APNS_P8_BASE64,
  },
  ysweet: {
    url: envVars.Y_SWEET_URL,
    backendPrivateKey: envVars.Y_SWEET_BACKEND_PRIVATE_KEY as string,
    backendKeyId: envVars.Y_SWEET_BACKEND_KEY_ID as string,
    servicePublicKeys: envVars.Y_SWEET_SERVICE_PUBLIC_KEYS as string,
    storagePrefix: envVars.Y_SWEET_STORAGE_PREFIX,
    contentEncryption: envVars.CANVAS_CONTENT_ENCRYPTION_ENABLED,
  },

  litellm: {
    baseUrl: envVars.LITELLM_BASE_URL,
    apiKey: envVars.LITELLM_API_KEY,
    askAiApiKey: envVars.ASK_AI_LITELLM_API_KEY || envVars.LITELLM_API_KEY,
    threadTypeClassificationApiKey: envVars.THREAD_TYPE_CLASSIFICATION_LITELLM_API_KEY,
    imageGenerationEndpoint: envVars.IMAGE_GENERATION_ENDPOINT,
    imageGenerationModel: envVars.IMAGE_GENERATION_MODEL,
    documentOutlineEnabled: envVars.DOCUMENT_OUTLINE_ENABLED,
  },
  messageClassifier: {
    url: envVars.MESSAGE_CLASSIFIER_URL,
    timeoutMs: envVars.MESSAGE_CLASSIFIER_TIMEOUT_MS,
  },
  jev: {
    apiKey: envVars.JEV_API_KEY,
    url: envVars.JEV_URL,
    model: envVars.JEV_MODEL,
    // Set by the deployer, not the public default: required before customer content goes to it.
    urlIsExplicit: Boolean(process.env.JEV_URL?.trim()),
  },
  xor: {
    apiKey: envVars.XOR_API_KEY,
    url: envVars.XOR_URL,
    model: envVars.XOR_MODEL,
  },
  decisionEngine: envVars.DECISION_ENGINE as 'xor' | 'jev',
  deskAi: {
    ticketDuplicateXorEnabled: envVars.TICKET_DUPLICATE_XOR_ENABLED as boolean,
    ticketDuplicateXorThreshold: envVars.TICKET_DUPLICATE_XOR_THRESHOLD as number,
    ticketDuplicateModel: envVars.TICKET_DUPLICATE_MODEL as string,
    ticketDuplicateXorSimilarThreshold: envVars.TICKET_DUPLICATE_XOR_SIMILAR_THRESHOLD as number,
    ticketDuplicateXorShadow: envVars.TICKET_DUPLICATE_XOR_SHADOW as boolean,
    ticketDuplicateLlmFallback: envVars.TICKET_DUPLICATE_LLM_FALLBACK as boolean,
    classificationXorEnabled: envVars.EMAIL_CLASSIFICATION_XOR_ENABLED as boolean,
    classificationModel: envVars.EMAIL_CLASSIFICATION_MODEL as string,
    priorityClassificationXorEnabled: envVars.PRIORITY_CLASSIFICATION_XOR_ENABLED as boolean,
    ticketFieldSuggestionsXorEnabled: envVars.TICKET_FIELD_SUGGESTIONS_XOR_ENABLED as boolean,
    deskSummariserModel: envVars.DESK_SUMMARISER_MODEL as string,
    attachmentSummariserModel: envVars.ATTACHMENT_SUMMARISER_MODEL as string,
    tagGenerationModel: envVars.TAG_GENERATION_MODEL as string,
    tagGenerationXorEnabled: envVars.TAG_GENERATION_XOR_ENABLED as boolean,
    shadowTagGenerationEnabled: envVars.SHADOW_TAG_GENERATION_ENABLED as boolean,
    shadowTagGenerationLogEnabled: envVars.SHADOW_TAG_GENERATION_LOG_ENABLED as boolean,
    titleGeneratorModel: envVars.TITLE_GENERATOR_MODEL as string,
    ticketBoardModel: envVars.TICKET_BOARD_MODEL as string,
    emailQuickRewriteModel: envVars.EMAIL_QUICK_REWRITE_MODEL as string,
  },
  decisionEval: {
    enabled: envVars.DECISION_EVAL_ENABLED,
    concurrency: envVars.DECISION_EVAL_CONCURRENCY as number,
  },
  elevenLabs: {
    apiKey: envVars.ELEVENLABS_API_KEY as string,
    apiUrl: (envVars.ELEVENLABS_API_URL as string).replace(/\/+$/, ''),
    sttUrl: (envVars.ELEVENLABS_API_URL as string).replace(/\/+$/, '').replace(/^http/, 'ws'),
    sttModel: envVars.ELEVENLABS_STT_MODEL as string,
    ttsModel: envVars.ELEVENLABS_TTS_MODEL as string,
    ttsVoiceId: envVars.ELEVENLABS_TTS_VOICE_ID as string,
  },
  voiceInputStream: {
    provider: envVars.VOICE_INPUT_STT_STREAM_PROVIDER as 'google' | 'elevenlabs',
  },
  tts: {
    provider: envVars.TTS_PROVIDER as 'azure' | 'elevenlabs',
  },
  genius: {
    apiUrl: envVars.GENIUS_API_URL,
    apiKey: envVars.GENIUS_API_KEY,
    queryRoutingKey: envVars.QUERY_ROUTING_KEY,
  },
  geniusUpiAnalytics: {
    apiUrl: envVars.GENIUS_UPI_ANALYTICS_API_URL,
    apiKey: envVars.GENIUS_UPI_ANALYTICS_API_KEY,
    username: envVars.GENIUS_UPI_ANALYTICS_USERNAME,
  },
  xyne: {
    apiKey: envVars.XYNE_API_KEY,
  },
  transcriptionAgentApiKey: envVars.TRANSCRIPTION_AGENT_API_KEY,
  transcriptionAgentName: envVars.TRANSCRIPTION_AGENT_NAME as string,
  mettleUserSyncApiKey: envVars.METTLE_USER_SYNC_API_KEY,
  teamIntelligenceSyncApiKey: envVars.TEAM_INTELLIGENCE_SYNC_API_KEY,
  telepresenceMonitoringApiKey: envVars.TELEPRESENCE_MONITORING_API_KEY,
  telepresenceMonitoringLifespanDays: envVars.TELEPRESENCE_MONITORING_LIFESPAN,
  apiSupportCsatApiKey: envVars.API_SUPPORT_CSAT_API_KEY,
  mettleApiBaseUrl: envVars.METTLE_API_BASE_URL,
  mettleToken: envVars.METTLE_TOKEN,
  bitbucket: {
    webhookSecret: envVars.SCM_WEBHOOK_SECRET,
    sshBaseUrl: envVars.BITBUCKET_SSH_BASE_URL,
    baseUrl: envVars.BITBUCKET_BASE_URL,
  },
  github: {
    webhookSecret: envVars.SCM_WEBHOOK_SECRET,
  },
  workingHours: {
    start: envVars.WORKING_HOUR_START,
    end: envVars.WORKING_HOUR_END,
  },
  superposition: {
    endpoint: envVars.SUPERPOSITION_ENDPOINT,
    token: envVars.SUPERPOSITION_TOKEN,
    orgId: envVars.SUPERPOSITION_ORG_ID,
    workspaceId: envVars.SUPERPOSITION_WORKSPACE_ID,
    lotusWorkspaceId: envVars.SUPERPOSITION_LOTUS_WORKSPACE_ID,
    pollingInterval: envVars.SUPERPOSITION_POLLING_INTERVAL,
    timeout: envVars.SUPERPOSITION_TIMEOUT,
    defaults: parseSuperpositionDefaults(envVars.SUPERPOSITION_DEFAULTS as string),
  },
  jenkins: {
    baseUrl: envVars.JENKINS_BASE_URL,
    jobPath: envVars.JENKINS_JOB_PATH,
    username: envVars.JENKINS_USERNAME,
    apiToken: envVars.JENKINS_API_TOKEN,
    webhookSecret: envVars.JENKINS_WEBHOOK_SECRET,
  },
  ticketDescriptionClean: {
    model: envVars.TICKET_DESC_CLEAN_MODEL,
    maxRetries: envVars.TICKET_DESC_CLEAN_MAX_RETRIES,
  },
  questionTimeoutMinutes: envVars.QUESTION_TIMEOUT_MINUTES,
  workerSchedulerEnabled: envVars.ENABLE_WORKER_SCHEDULER,

  automations: {
    workerConcurrency: envVars.AUTOMATION_WORKER_CONCURRENCY as number,
  },

  workflows: {
    workerEnabled: envVars.ENABLE_WORKFLOWS_WORKER as boolean,
    workerConcurrency: envVars.WORKFLOWS_WORKER_CONCURRENCY as number,
    lockDurationMs: envVars.WORKFLOWS_LOCK_DURATION_MS as number,
    baseUrl: (envVars.WORKFLOWS_BASE_URL || envVars.BACKEND_URL) as string,
    transitClientKey: envVars.SERVICE_ENCRYPTION_KEY as string,
    proxyServerKeys: envVars.WORKFLOW_PROXY_SERVER_KEYS as string,
    sandboxEnabled: envVars.ENABLE_WORKFLOWS_SANDBOX as boolean,
    conversationalFlow: {
      workerEnabled: envVars.ENABLE_CONVERSATIONAL_FLOW_WORKER as boolean,
      workerConcurrency: envVars.CONVERSATIONAL_FLOW_WORKER_CONCURRENCY as number,
      lockDurationMs: envVars.CONVERSATIONAL_FLOW_LOCK_DURATION_MS as number,
    },
  },
  ticketCleanupWorkerEnabled: envVars.ENABLE_TICKET_CLEANUP_WORKER,
  notificationWorkerEnabled: envVars.ENABLE_NOTIFICATION_WORKER,
  messageClassificationEnabled: envVars.ENABLE_MESSAGE_CLASSIFICATION,
  messageClassification: {
    model: envVars.MESSAGE_CLASSIFIER_MODEL,
    debounceMs: envVars.MESSAGE_CLASSIFICATION_DEBOUNCE_MS as number,
    dmContextMessages: envVars.MESSAGE_CLASSIFICATION_DM_CONTEXT as number,
    minNewMessages: envVars.MESSAGE_CLASSIFICATION_MIN_NEW_MESSAGES as number,
    minThreadSize: envVars.MESSAGE_CLASSIFICATION_MIN_THREAD_SIZE as number,
  },
  runWorkerInBackend: envVars.RUN_WORKER_IN_BACKEND,
  recapScheduler: {
    enabled: envVars.ENABLE_RECAP_SCHEDULER,
    generationCron: envVars.RECAP_GENERATION_CRON,
    cleanupCron: envVars.RECAP_CLEANUP_CRON,
    retentionDays: envVars.RECAP_RETENTION_DAYS,
  },
  deskReportScheduler: {
    enabled: envVars.ENABLE_DESK_REPORT_SCHEDULER,
    generationCron: envVars.DESK_REPORT_GENERATION_CRON,
    cleanupCron: envVars.DESK_REPORT_CLEANUP_CRON,
    retentionDays: envVars.DESK_REPORT_RETENTION_DAYS,
  },
  otel: {
    metricsEnabled: envVars.ENABLE_OTEL_METRICS,
    baseUrl: envVars.OTEL_BASE_URL,
    serviceName: envVars.OTEL_SERVICE_NAME,
    exportIntervalMs: envVars.OTEL_EXPORT_INTERVAL_MS,
    aclQueryMetricsEnabled: envVars.ENABLE_ACL_QUERY_METRICS,
  },
  xyneAiExtended: {
    url: envVars.XYNE_AI_EXTENDED_URL,
  },
  jwt: {
    secret: envVars.JWT_SECRET as string,
    expirationSeconds: envVars.JWT_EXPIRATION_SECONDS,
    forceLogoutBefore: envVars.FORCE_LOGOUT_BEFORE,
  },
  session: {
    expiryDays: envVars.SESSION_EXPIRY_DAYS,
  },
  pendingOAuthTokens: {
    redisKeyPrefix: 'pendingauth:oauth:',
    ttlSeconds: 10 * 60,
  },
  recentVisitedConversations: {
    lookbackDays: envVars.RECENT_VISITED_LOOKBACK_DAYS,
  },
  pulse: {
    // Comma-separated channel IDs that have Pulse enabled (empty = disabled everywhere)
    enabledChannels: (envVars.PULSE_ENABLED_CHANNELS as string)
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean),
    apiUrl: envVars.PULSE_API_URL as string,
    authorization: envVars.PULSE_AUTHORIZATION as string,
  },
  threadSummary: {
    // Comma-separated channel IDs that have the AI thread catch-up summary enabled, or "all" for every channel (empty = disabled everywhere)
    enabledChannels: (envVars.THREAD_SUMMARY_ENABLED_CHANNELS as string)
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean),
    minMessages: envVars.THREAD_SUMMARY_MIN_MESSAGES as number,
    messageLimit: envVars.THREAD_SUMMARY_MESSAGE_LIMIT as number,
    llmTimeoutMs: envVars.THREAD_SUMMARY_LLM_TIMEOUT_MS as number,
    minSummaryMaxTokens: envVars.THREAD_SUMMARY_MIN_SUMMARY_MAX_TOKENS as number,
    maxSummaryMaxTokens: envVars.THREAD_SUMMARY_MAX_SUMMARY_MAX_TOKENS as number,
    transcriptCharsPerMaxToken: envVars.THREAD_SUMMARY_TRANSCRIPT_CHARS_PER_MAX_TOKEN as number,
  },
  jira: {
    baseUrl: envVars.JUSPAY_JIRA_BASEURL as string,
    eulerBotEmail: envVars.JIRA_EULER_BOT_EMAIL as string,
    eulerBotAuthToken: envVars.JIRA_EULER_BOT_AUTH_TOKEN as string,
    migrationBotEmail: envVars.JIRA_MIGRATION_BOT_EMAIL as string,
    migrationBotAuthToken: envVars.JIRA_MIGRATION_BOT_AUTH_TOKEN as string,
    migrationUserMapCsvLocation: envVars.JIRA_MIGRATION_USER_MAP_CSV_LOCATION as string,
  },
  jiraMigration: {
    issuePageSize: envVars.JIRA_MIGRATION_ISSUE_PAGE_SIZE as number,
    batchDelayMs: envVars.JIRA_MIGRATION_BATCH_DELAY_MS as number,
    reportCanvasChannelId: envVars.JIRA_MIGRATION_REPORT_CANVAS_CHANNEL_ID as string,
    unresolvedUsersPath: envVars.JIRA_MIGRATION_UNRESOLVED_USERS_PATH as string,
  },
  confluence: {
    baseUrl: envVars.CONFLUENCE_BASE_URL as string,
    email: envVars.CONFLUENCE_EMAIL as string,
    apiToken: envVars.CONFLUENCE_API_TOKEN as string,
    authToken: envVars.CONFLUENCE_AUTH_TOKEN as string,
    migrationFallbackEmail: envVars.CONFLUENCE_MIGRATION_FALLBACK_EMAIL as string,
    importBatchSize: envVars.CONFLUENCE_IMPORT_BATCH_SIZE as number,
    importBatchCooldownMs: envVars.CONFLUENCE_IMPORT_BATCH_COOLDOWN_MS as number,
    importActorUserId: envVars.CONFLUENCE_IMPORT_ACTOR_USER_ID as string,
  },
  enc: {
    enableDbEncryption: envVars.ENABLE_DB_ENCRYPTION as boolean,
    storageFileChunkSize: envVars.STORAGE_FILE_CHUNK_SIZE as number,
    encryptedFieldsCacheTtlMs: envVars.ENCRYPTED_FIELDS_CACHE_TTL_MS as number,
    requestRulesCacheTtlMs: envVars.REQUEST_RULES_CACHE_TTL_MS as number,
    orgProvisionEnabled: envVars.ENC_ORG_PROVISION as boolean,
    workspaceProvisionEnabled: envVars.ENC_WORKSPACE_PROVISION as boolean,
  },
  encryptionKey: envVars.ENCRYPTION_KEY as string,
  formFieldTextHashKey: envVars.FORM_FIELD_TEXT_HASH_KEY as string,
  enableFileIndexing: envVars.ENABLE_FILE_INDEXING as boolean,
  enableDriveImportWorker: envVars.ENABLE_DRIVE_IMPORT_WORKER as boolean,
  driveImport: {
    maxFileBytes: envVars.DRIVE_IMPORT_MAX_FILE_BYTES as number,
    maxFiles: envVars.DRIVE_IMPORT_MAX_FILES as number,
    maxTotalBytes: envVars.DRIVE_IMPORT_MAX_TOTAL_BYTES as number,
    maxDepth: envVars.DRIVE_IMPORT_MAX_DEPTH as number,
  },
  meetTranscripts: {
    enabled: envVars.GOOGLE_MEET_TRANSCRIPTS_ENABLED as boolean,
  },
  email: {
    clientId: envVars.GOOGLE_CLIENT_ID as string,
    clientSecret: envVars.GOOGLE_CLIENT_SECRET as string,
    iosClientId: envVars.GOOGLE_IOS_CLIENT_ID as string,
    redirectUri: envVars.GOOGLE_REDIRECT_URI as string,
    refreshToken: envVars.GOOGLE_REFRESH_TOKEN as string,
    fromEmail: envVars.EMAIL_FROM as string,
    fromName: envVars.EMAIL_FROM_NAME as string,
    proxyUrl: (envVars.EMAIL_PROXY_URL as string).trim(),
  },
  microsoftGraph: {
    baseUrl: envVars.MICROSOFT_GRAPH_BASE_URL as string,
    clientStateBackfillEnabled: envVars.MICROSOFT_GRAPH_CLIENT_STATE_BACKFILL_ENABLED as boolean,
  },
  xyneClaw: {
    enabled: envVars.XYNE_CLAW_ENABLED as boolean,
    url: envVars.XYNE_CLAW_URL as string,
    delegationPrivateKey: envVars.CLAW_DELEGATION_PRIVATE_KEY as string,
    delegationKeyId: envVars.CLAW_DELEGATION_KEY_ID as string,
    delegationPublicKeys: envVars.CLAW_DELEGATION_PUBLIC_KEYS as string,
    servicePublicKeys: envVars.CLAW_SERVICE_PUBLIC_KEYS as string,
    runtimePublicKeys: envVars.CLAW_RUNTIME_PUBLIC_KEYS as string,
    dataPlanePublicKeys: envVars.CLAW_DATA_PLANE_PUBLIC_KEYS as string,
    authUrl: envVars.XYNE_CLAW_AUTH_URL as string,
    webhookUrl: envVars.XYNE_CLAW_WEBHOOK_URL as string,
    clawAuthCallbackUrlAutomation: envVars.XYNE_CLAW_AUTH_CALLBACK_URL_AUTOMATION as string,
    callbackUrl: (envVars.XYNE_CLAW_CALLBACK_URL || envVars.BACKEND_URL) as string,
    debugProxyTimeoutMs: envVars.CLAW_DEBUG_PROXY_TIMEOUT_MS as string,
  },
  internalS2sKey: envVars.INTERNAL_S2S_KEY as string,
  userDeactivationServiceSecret: envVars.USER_DEACTIVATION_SERVICE_SECRET as string,
  mtlsService: {
    url: envVars.MTLS_SERVICE_URL as string,
    spacesPrivateKey: envVars.MTLS_SPACES_PRIVATE_KEY as string,
    spacesKeyId: envVars.MTLS_SPACES_KEY_ID as string,
    servicePublicKeys: envVars.MTLS_SERVICE_PUBLIC_KEYS as string,
    requestTimeoutMs: envVars.MTLS_SERVICE_REQUEST_TIMEOUT_MS as number,
  },
  // Google OAuth error codes from the owning client that mean permanent revocation.
  googleAuthPermanentErrors: (envVars.GOOGLE_AUTH_PERMANENT_ERRORS as string)
    .split(',')
    .map((code: string) => code.trim())
    .filter(Boolean),
  googleAuthClientErrors: (envVars.GOOGLE_AUTH_CLIENT_ERRORS as string)
    .split(',')
    .map((code: string) => code.trim())
    .filter(Boolean),
  // Kill switch for provider-revocation verification during session refresh.
  enableProviderRevocationCheck: envVars.ENABLE_PROVIDER_REVOCATION_CHECK as boolean,
  apps: {
    internalHostMap: parseInternalAppHostMap(envVars.INTERNAL_APP_HOST_MAP as string),
  },
  ssrf: {
    // Host suffixes refused for outbound external fetches.
    blockedHostSuffixes: (envVars.SSRF_BLOCKED_HOST_SUFFIXES as string)
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    egressProxyUrl: (envVars.HTTPS_PROXY as string).trim(),
    workflowEgressAllowedHosts: (envVars.WORKFLOW_EGRESS_ALLOWED_HOSTS as string).trim(),
  },
  linkPreview: {
    // Optional forward-proxy for the link-preview fetch.
    egressProxyUrl: (envVars.LINK_PREVIEW_EGRESS_PROXY_URL as string).trim(),
  },
  askAI: {
    version: envVars.ASK_AI_VERSION as 'v1' | 'v2',
  },
  internal: {
    serviceSigningKey: envVars.SERVICE_SIGNING_KEY as string,
    encryptionServicePublicKeys: envVars.ENCRYPTION_SERVICE_PUBLIC_KEYS as string,
    tokenSigningKey: envVars.TOKEN_SIGNING_KEY as string,
    tokenVerifyKey: envVars.TOKEN_VERIFY_KEY as string,
    encryptionServiceUrl: envVars.ENCRYPTION_SERVICE_URL as string,
    transitProxyEnabled: envVars.TRANSIT_PROXY_ENABLED as boolean,
    transcriptSealingEnabled: envVars.TRANSCRIPT_SEALING_ENABLED as boolean,
    transcriptSealingSince: envVars.TRANSCRIPT_SEALING_SINCE ? new Date(envVars.TRANSCRIPT_SEALING_SINCE as string) : null,
    transitProxyEgressUrl: (envVars.TRANSIT_PROXY_EGRESS_URL as string).trim().replace(/\/+$/, ''),
    transitProxyEgressKeyVersion: envVars.TRANSIT_PROXY_EGRESS_KEY_VERSION as number,
    transitProxyEgressTimeoutMs: envVars.TRANSIT_PROXY_EGRESS_TIMEOUT_MS as number,
    encryptionRequestTimeoutMs: envVars.ENCRYPTION_REQUEST_TIMEOUT_MS as number,
  },
  clawUser: {
    jwtTtlSeconds: envVars.CLAW_USER_JWT_TTL_SECONDS as number,
    requestMaxAgeSeconds: envVars.CLAW_USER_REQUEST_MAX_AGE_SECONDS as number,
  },
  emailFetch: {
    batchSize: envVars.EMAIL_FETCH_BATCH_SIZE as number,
    batchDelayMs: envVars.EMAIL_FETCH_BATCH_DELAY_MS as number,
    gmailWebhookMaxBatch: envVars.GMAIL_WEBHOOK_MAX_BATCH as number,
  },
  emailMergeModeDefault: envVars.EMAIL_MERGE_MODE_DEFAULT as 'DISABLED' | 'ENABLED',
  docling: {
    enabled: envVars.DOCLING_ENABLED as boolean,
    baseUrl: envVars.DOCLING_BASE_URL as string,
    healthEndpoint: envVars.DOCLING_HEALTH_ENDPOINT as string,
    processEndpoint: envVars.DOCLING_PROCESS_ENDPOINT as string,
    timeoutMs: envVars.DOCLING_TIMEOUT_MS as number,
    healthCacheTtlMs: envVars.DOCLING_HEALTH_CACHE_TTL_MS as number,
    doOcr: envVars.DOCLING_DO_OCR as boolean,
    tempResultsDir: envVars.DOCLING_TEMP_RESULTS_DIR as string,
    wrapperGlobalActiveKey: envVars.DOCLING_WRAPPER_GLOBAL_ACTIVE_KEY as string,
  },
  kbIngestion: {
    queuePriority: envVars.KB_INGESTION_QUEUE_PRIORITY as number,
    ocrPriority: envVars.KB_INGESTION_OCR_PRIORITY as number,
    attachmentOcrPriority: envVars.ATTACHMENT_OCR_PRIORITY as number,
  },
  fileNameOnlyFeed: {
    enabled: envVars.FILE_NAME_ONLY_FEED_ENABLED as boolean,
    queuePriority: envVars.FILE_NAME_ONLY_FEED_PRIORITY as number,
  },
  fileContentFeed: {
    enabled: envVars.FILE_CONTENT_ENABLED as boolean,
  },
  doclingScheduler: {
    enabled: envVars.DOCLING_ASYNC_SCHEDULER_ENABLED as boolean,
    routePdfs: envVars.DOCLING_ROUTE_PDFS_TO_SCHEDULER as boolean,
    role: envVars.DOCLING_SCHEDULER_ROLE as string,
    pollMs: envVars.DOCLING_SCHEDULER_POLL_MS as number,
    leaseMs: envVars.DOCLING_SCHEDULER_LEASE_MS as number,
    splitConcurrency: envVars.DOCLING_SCHEDULER_SPLIT_CONCURRENCY as number,
    maxSplitAttempts: envVars.DOCLING_SCHEDULER_MAX_SPLIT_ATTEMPTS as number,
    activeOcrFiles: envVars.DOCLING_SCHEDULER_ACTIVE_OCR_FILES as number,
    admittedPageBudget: envVars.DOCLING_SCHEDULER_ADMITTED_PAGE_BUDGET as number,
    perFileInflightParts: envVars.DOCLING_SCHEDULER_PER_FILE_INFLIGHT_PARTS as number,
    perFileInflightPages: envVars.DOCLING_SCHEDULER_PER_FILE_INFLIGHT_PAGES as number,
    maxPartAttempts: envVars.DOCLING_SCHEDULER_MAX_PART_ATTEMPTS as number,
    maxWriteAttempts: envVars.DOCLING_SCHEDULER_MAX_WRITE_ATTEMPTS as number,
    submitConcurrency: envVars.DOCLING_SCHEDULER_SUBMIT_CONCURRENCY as number,
    submitClaimBatchSize: envVars.DOCLING_SCHEDULER_SUBMIT_CLAIM_BATCH_SIZE as number,
    submitPrefetchMultiplier: envVars.DOCLING_SCHEDULER_SUBMIT_PREFETCH_MULTIPLIER as number,
    maxConcurrentClaimers: envVars.DOCLING_SCHEDULER_MAX_CONCURRENT_CLAIMERS as number,
    submitterShutdownDrainMs: envVars.DOCLING_SCHEDULER_SUBMITTER_SHUTDOWN_DRAIN_MS as number,
    admissionPollMs: envVars.DOCLING_SCHEDULER_ADMISSION_POLL_MS as number,
    permitReconcileBatch: envVars.DOCLING_SCHEDULER_PERMIT_RECONCILE_BATCH as number,
    retryBaseMs: envVars.DOCLING_SCHEDULER_RETRY_BASE_MS as number,
    retryMaxMs: envVars.DOCLING_SCHEDULER_RETRY_MAX_MS as number,
    vespaWritePermits: envVars.DOCLING_SCHEDULER_VESPA_WRITE_PERMITS as number,
    vespaWritePermitTtlMs: envVars.DOCLING_SCHEDULER_VESPA_WRITE_PERMIT_TTL_MS as number,
    vespaWriteTimeoutMs: envVars.DOCLING_SCHEDULER_VESPA_WRITE_TIMEOUT_MS as number,
    maxVespaPayloadBytes: envVars.DOCLING_SCHEDULER_MAX_VESPA_PAYLOAD_BYTES as number,
    pageChunkSize: envVars.DOCLING_PAGE_CHUNK_SIZE as number,
    storageRoot: envVars.DOCLING_ASYNC_STORAGE_ROOT as string,
    keepTempResults: envVars.DOCLING_KEEP_TEMP_RESULTS as boolean,
    submitPermits: envVars.DOCLING_ASYNC_SUBMIT_PERMITS as number,
    submitPermitLeaseTtlMs: envVars.DOCLING_ASYNC_SUBMIT_PERMIT_LEASE_TTL_MS as number,
    resultsStream: envVars.DOCLING_RESULTS_STREAM as string,
    resultKeyPrefix: envVars.DOCLING_RESULT_KEY_PREFIX as string,
    resultGroup: envVars.DOCLING_SCHEDULER_RESULT_GROUP as string,
    resultReadCount: envVars.DOCLING_RESULT_READ_COUNT as number,
    resultBlockMs: envVars.DOCLING_RESULT_BLOCK_MS as number,
    resultMinIdleMs: envVars.DOCLING_RESULT_MIN_IDLE_MS as number,
    runtimeConfigKey: envVars.DOCLING_RUNTIME_CONFIG_KEY as string,
    runtimeConfigPollMs: envVars.DOCLING_RUNTIME_CONFIG_POLL_MS as number,
    serviceUrl: envVars.DOCLING_SERVICE_URL as string,
    submitRetries: envVars.DOCLING_ASYNC_SUBMIT_RETRIES as number,
    submitRetryDelayMs: envVars.DOCLING_ASYNC_SUBMIT_RETRY_DELAY_MS as number,
    submitTimeoutMs: envVars.DOCLING_ASYNC_SUBMIT_TIMEOUT_MS as number,
  },
  pdf: {
    maxPdfPageCount: envVars.MAX_PDF_PAGE_COUNT as number,
    disableFallbacks: envVars.PDF_PROCESSING_DISABLE_FALLBACKS as boolean,
    asyncSyncFallbackEnabled: envVars.PDF_ASYNC_SYNC_FALLBACK_ENABLED as boolean,
    qpdfTimeoutMs: envVars.QPDF_TIMEOUT_MS as string,
    // LightOnOCR synchronous fallback engine. Active only when a URL is set
    // (points at the wrapper's /process). The Mode B OCR step.
    lightOnOcr: {
      url: envVars.PDF_LIGHTONOCR_SYNC_URL as string,
      timeoutMs: envVars.PDF_LIGHTONOCR_SYNC_TIMEOUT_MS as number,
      enabled: Boolean(envVars.PDF_LIGHTONOCR_SYNC_URL),
    },
  },
  redis: {
    host: envVars.REDIS_HOST as string,
    port: envVars.REDIS_PORT as number,
    password: envVars.REDIS_PASSWORD as string,
    tls: envVars.REDIS_TLS as boolean,
    iamAuth: envVars.REDIS_IAM_AUTH as boolean,
    tlsCa: envVars.REDIS_TLS_CA as string,
  },
  dataSource: {
    allowPrivateHosts: envVars.DATA_SOURCE_ALLOW_PRIVATE_HOSTS as boolean,
  },
  uploads: {
    archiveScreening: envVars.UPLOAD_ARCHIVE_SCREENING as 'shadow' | 'enforce',
  },
  pyroscope: {
    enabled: envVars.PYROSCOPE_ENABLED as boolean,
    serverAddress: envVars.PYROSCOPE_SERVER_ADDRESS as string,
    flushIntervalMs: envVars.PYROSCOPE_FLUSH_INTERVAL_MS as number,
  },
  deepResearchBaseUrl: envVars.DEEP_RESEARCH_BASE_URL as string,
  // ── Formerly read straight from process.env ──
  enableDevAuth: envVars.ENABLE_DEV_AUTH as boolean,
  enableOrgCreation: envVars.ENABLE_ORG_CREATION as boolean,
  allowedRedirectOrigins: envVars.ALLOWED_REDIRECT_ORIGINS as string,
  defaultAdminEmail: envVars.DEFAULT_ADMIN_EMAIL as string,
  testAuth: {
    email: envVars.TEST_AUTH_EMAIL as string,
    name: envVars.TEST_AUTH_NAME as string,
  },
  apiBaseUrl: envVars.API_BASE_URL as string,
  appJwtKey: envVars.APP_JWT_KEY as string,
  sudoQueryToken: envVars.SUDO_QUERY_TOKEN as string,
  google: {
    cloudProjectId: envVars.GOOGLE_CLOUD_PROJECT_ID as string,
    pubsubTopic: envVars.GOOGLE_PUBSUB_TOPIC as string,
    pubsubServiceAccountBase64: envVars.GOOGLE_PUBSUB_SERVICE_ACCOUNT_BASE64 as string,
    pubsubPushServiceAccountEmail: envVars.GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT_EMAIL as string,
    pubsubPushSubscription: envVars.GOOGLE_PUBSUB_PUSH_SUBSCRIPTION as string,
    pubsubDeliveryMode: envVars.GOOGLE_PUBSUB_DELIVERY_MODE as 'push' | 'pull' | 'poll',
    pollIntervalMs: (envVars.GMAIL_POLL_INTERVAL_SECONDS as number) * 1000,
    pollConcurrency: envVars.GMAIL_POLL_CONCURRENCY as number,
    pubsubPullSubscription: envVars.GOOGLE_PUBSUB_PULL_SUBSCRIPTION as string,
    pubsubDeadLetterTopic: envVars.GOOGLE_PUBSUB_DEAD_LETTER_TOPIC as string,
    pubsubMaxDeliveryAttempts: envVars.GOOGLE_PUBSUB_MAX_DELIVERY_ATTEMPTS as number,
    pubsubPullMaxMessages: envVars.GOOGLE_PUBSUB_PULL_MAX_MESSAGES as number,
  },
  notion: {
    clientId: envVars.NOTION_CLIENT_ID as string,
    clientSecret: envVars.NOTION_CLIENT_SECRET as string,
    redirectUri: envVars.NOTION_REDIRECT_URI as string,
  },
  microsoft: {
    clientId: envVars.MICROSOFT_CLIENT_ID as string,
    clientSecret: envVars.MICROSOFT_CLIENT_SECRET as string,
    tenantId: envVars.MICROSOFT_TENANT_ID as string,
    calendarSubscriptionTtlMinutes: envVars.MICROSOFT_CALENDAR_SUBSCRIPTION_TTL_MINUTES as string,
  },
  vespaWorkerEnabled: envVars.ENABLE_VESPA_WORKER as boolean,
  vespaFileWorkerEnabled: envVars.ENABLE_VESPA_FILE_WORKER as boolean,
  proactiveNudgeWorkerEnabled: envVars.ENABLE_PROACTIVE_NUDGE_WORKER as boolean,
  userActivityEventsEnabled: envVars.ENABLE_USER_ACTIVITY_EVENTS as boolean,
  callValidationWorkerEnabled: envVars.ENABLE_CALL_VALIDATION_WORKER as boolean,
  notificationProducerEnabled: envVars.ENABLE_NOTIFICATION_PRODUCER as boolean,
  cron: {
    gmailWatchRenewal: envVars.GMAIL_WATCH_RENEWAL_CRON as string,
    calendarRenewal: envVars.CALENDAR_RENEWAL_CRON as string,
  },
  vespa: {
    namespace: envVars.VESPA_NAMESPACE as string,
    cluster: envVars.CLUSTER as string,
    pageSize: envVars.VESPA_PAGE_SIZE as number,
    debugMode: envVars.VESPA_DEBUG_MODE as boolean,
    maxRetryAttempts: envVars.VESPA_MAX_RETRY_ATTEMPTS as number,
    retryDelayMs: envVars.VESPA_RETRY_DELAY as number,
    feedTimeoutMs: envVars.VESPA_FEED_TIMEOUT_MS as number,
    backfillAgeDays: envVars.VESPA_BACKFILL_AGE_DAYS as number,
    feedUrl: envVars.VESPA_FEED_URL as string,
    queryUrl: envVars.VESPA_QUERY_URL as string,
    brainSearchEnabled: envVars.ENABLE_BRAIN_SEARCH as boolean,
    brainIngestEnabled: envVars.ENABLE_BRAIN_INGEST as boolean,
    queryToken: envVars.VESPA_QUERY_TOKEN as string,
    feedToken: envVars.VESPA_FEED_TOKEN as string,
    gatewayUrl: envVars.VESPA_GATEWAY_URL as string | undefined,
    gatewayToken: envVars.VESPA_GATEWAY_TOKEN as string,
    orchestratorPort: envVars.ORCHESTRATOR_PORT as number | undefined,
    orchestratorUrl: envVars.ORCHESTRATOR_URL as string | undefined,
    orchestratorToken: envVars.ORCHESTRATOR_TOKEN as string,
    orchestratorPushWindow: envVars.ORCHESTRATOR_PUSH_WINDOW as number,
    orchestratorFilePushWindow: envVars.ORCHESTRATOR_FILE_PUSH_WINDOW as number,
    configServerUrl: envVars.VESPA_CONFIG_SERVER_URL as string,
    hydrateResultsFromDb: envVars.VESPA_HYDRATE_RESULTS_FROM_DB as boolean,
    queueNames: envVars.VESPA_QUEUE_NAMES as string,
    fileQueueName: envVars.VESPA_FILE_QUEUE_NAME as string,
    workerQueueName: envVars.VESPA_WORKER_QUEUE_NAME as string,
    backfillQueueNames: envVars.VESPA_BACKFILL_QUEUE_NAMES as string,
    backfillFileQueueName: envVars.VESPA_BACKFILL_FILE_QUEUE_NAME as string,
    fileWorkerConcurrency: envVars.VESPA_FILE_WORKER_CONCURRENCY as number,
    workerConcurrency: envVars.VESPA_WORKER_CONCURRENCY as number,
    backfillWorkerFanoutLastMessageOnly: envVars.VESPA_BACKFILL_WORKER_FANOUT_LAST_MESSAGE_ONLY as boolean,
    orchestratorEnabled: envVars.ORCHESTRATOR_ENABLED as boolean,
    orchestratorLanes: envVars.ORCHESTRATOR_LANES as string | undefined,
    orchestratorConcurrency: envVars.ORCHESTRATOR_CONCURRENCY as string | undefined,
    gatewayTransitKeyVersion: envVars.VESPA_GATEWAY_TRANSIT_KEY_VERSION as number | undefined,
  },
  zero: {
    upstreamDb: envVars.ZERO_UPSTREAM_DB as string,
    maxRequests: envVars.ZERO_MAX_REQUESTS as number,
    requestWindowSeconds: envVars.ZERO_REQUEST_WINDOW as number,
  },
  alertBlacklistedLabels: envVars.ALERT_BLACKLISTED_LABELS as string,
  snsBlacklistedLabels: envVars.SNS_BLACKLISTED_LABELS as string,
  notificationTraceUserIds: envVars.NOTIFICATION_TRACE_USER_IDS as string,
  lotusOwnMessagePrefetchEnabled: envVars.LOTUS_OWN_MESSAGE_PREFETCH_ENABLED as boolean,
  releaseAutostubMissingTickets: envVars.RELEASE_AUTOSTUB_MISSING_TICKETS as string,
  presenceOfflineGracePeriodMs: envVars.PRESENCE_OFFLINE_GRACE_PERIOD_MS as number,
  soffice: {
    path: envVars.SOFFICE_PATH as string,
    maxConcurrency: envVars.SOFFICE_MAX_CONCURRENCY as number,
  },
  stageEtaDeadline: {
    batchSize: envVars.STAGE_ETA_DEADLINE_BATCH_SIZE as number,
    batchSleepMs: envVars.STAGE_ETA_DEADLINE_BATCH_SLEEP_MS as number,
  },
  retry: {
    attempts: envVars.RETRY_ATTEMPTS as number,
    baseDelayMs: envVars.RETRY_BASE_DELAY_MS as number,
    maxDelayMs: envVars.RETRY_MAX_DELAY_MS as number,
    connectMaxDelayMs: envVars.CONNECT_RETRY_MAX_DELAY_MS as number,
  },
};

/**
 * The default to pass a Superposition read for `key`: this stack's SUPERPOSITION_DEFAULTS value
 * when it has the code default's type, else the code default itself.
 */
export function superpositionDefault<T>(key: string, codeDefault: T): T {
  const value = config.superposition.defaults[key];
  return value !== undefined && typeof value === typeof codeDefault ? (value as T) : codeDefault;
}
