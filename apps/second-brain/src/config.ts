import { homedir } from "node:os";
import { join, resolve } from "node:path";

const env = (key: string, fallback: string): string => process.env[key]?.trim() || fallback;

export const CONFIG = {
  host: env("BRAIN_HOST", "127.0.0.1"),
  port: Number(env("BRAIN_PORT", "3077")),
  /** One folder per user lives under this root: <root>/<userId>/{raw,wiki,...}. */
  root: resolve(env("BRAIN_ROOT", join(homedir(), "Documents", "second-brain", "brains"))),
  /** User the UI starts with. Should be the xyne-spaces user id so claw can find the brain. */
  defaultUserId: env("BRAIN_DEFAULT_USER_ID", "local-user"),
  orgId: env("BRAIN_ORG_ID", ""),
  workspaceId: env("BRAIN_WORKSPACE_ID", ""),
  vespa: {
    feedUrl: env("VESPA_FEED_URL", "http://localhost:8080"),
    queryUrl: env("VESPA_QUERY_URL", "http://localhost:8081"),
    namespace: env("VESPA_NAMESPACE", "namespace"),
  },
  agent: {
    /** Which coding agent compiles sources into pages: "claude" (Claude Code) or "codex" (OpenAI Codex CLI). */
    backend: env("BRAIN_AGENT", "claude") as "claude" | "codex",
    /** Claude Code CLI. */
    bin: env("BRAIN_CLAUDE_BIN", "claude"),
    model: env("BRAIN_CLAUDE_MODEL", ""),
    /** Codex CLI; signs in with ChatGPT (`codex login`). Model defaults to the one in ~/.codex/config.toml. */
    codexBin: env("BRAIN_CODEX_BIN", "codex"),
    codexModel: env("BRAIN_CODEX_MODEL", ""),
    codexEffort: env("BRAIN_CODEX_EFFORT", "medium"),
    maxBudgetUsd: env("BRAIN_MAX_BUDGET_USD", ""),
    timeoutMs: Number(env("BRAIN_AGENT_TIMEOUT_MS", String(30 * 60_000))),
    /** Validation fix-up rounds after the main ingest run. */
    fixRounds: Number(env("BRAIN_FIX_ROUNDS", "2")),
    /** Small sources are compiled several per agent run: at most this many, and this many lines in all. */
    batchMax: Number(env("BRAIN_BATCH_MAX", "6")),
    batchLines: Number(env("BRAIN_BATCH_LINES", "300")),
    /** Compile agent runs at the same time. */
    workers: Math.max(1, Number(env("BRAIN_WORKERS", "1"))),
  },
  /** Shared secret for the /internal/v1 API used by xyne-claw. Internal API is off when empty. */
  s2sKey: env("BRAIN_S2S_KEY", ""),
  pageWordLimit: 1200,
} as const;
