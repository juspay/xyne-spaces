/**
 * What differs between model providers, in one table: where a key may go, how a stored OAuth
 * bundle presents its key, and what the runtime gets in its place. A provider not listed is
 * one with a plain key, sent to the row's baseUrl or LiteLLM.
 */
import { CONFIG } from "../config.js";
import { extractClaudeBearer } from "./claude-creds.js";
import { extractCodexBearer } from "./codex-creds.js";
import { claudeStandIn, codexStandIn } from "./data-plane-credentials.js";

interface ProviderCfg {
  baseUrl?: string | undefined;
  authType?: string | undefined;
}

interface ProviderSpec {
  /** Where its key may be sent. Sealed with the key, so the runtime can't point it anywhere else. */
  baseUrl: (cfg: ProviderCfg) => string;
  /** A stored OAuth bundle → the key it presents (its access_token). Absent: the stored value is the key. */
  bearer?: (stored: string) => string;
  /** What the runtime gets for an OAuth credential: shaped like its token, carrying the handle (data-plane-credentials.ts). */
  standIn?: (handle: string, facts: Record<string, unknown>) => string;
  /** An API key (not OAuth) goes as `x-api-key`, not as a bearer. */
  xApiKey?: true;
}

export const PROVIDERS = {
  claude: {
    baseUrl: (c) => c.baseUrl || "https://api.anthropic.com",
    bearer: extractClaudeBearer,
    standIn: (handle) => claudeStandIn(handle),
    xApiKey: true,
  },
  codex: {
    // OAuth tokens only work on the ChatGPT backend, whatever baseUrl the row carries.
    baseUrl: (c) => (c.authType === "oauth_token" ? "https://chatgpt.com/backend-api" : c.baseUrl || "https://api.openai.com/v1"),
    bearer: extractCodexBearer,
    // The ChatGPT account id is a fact the data plane read from the token (kinds table `account`).
    standIn: (handle, facts) => codexStandIn(typeof facts["account"] === "string" ? facts["account"] : undefined, handle),
  },
  copilot: { baseUrl: (c) => c.baseUrl || "https://api.openai.com/v1" },
  openrouter: { baseUrl: (c) => c.baseUrl || "https://openrouter.ai/api/v1" },
} satisfies Record<string, ProviderSpec>;

export type ProviderId = keyof typeof PROVIDERS;

const specOf = (provider: string): ProviderSpec | undefined => (PROVIDERS as Record<string, ProviderSpec>)[provider];

/** Where `provider`'s key may be sent: the same endpoints xyne-claw's resolveModel used. */
export function providerBaseUrl(provider: string, cfg: ProviderCfg): string {
  return specOf(provider)?.baseUrl(cfg) ?? (cfg.baseUrl || CONFIG.litellmBaseUrl);
}

/** The key a stored secret presents: OAuth bundles (Claude, Codex) carry it as access_token. */
export function bearerOf(provider: string, stored: string): string {
  return specOf(provider)?.bearer?.(stored) ?? stored;
}

/** What the runtime gets in place of `provider`'s key: a stand-in for an OAuth token, else the handle. */
export function runtimeKey(provider: string, cfg: { authType?: string | undefined; facts?: Record<string, unknown> | undefined }, handle: string): string {
  const standIn = cfg.authType === "oauth_token" ? specOf(provider)?.standIn : undefined;
  return standIn ? standIn(handle, cfg.facts ?? {}) : handle;
}

/**
 * The credential kind the data plane's table (CLAW_CREDENTIAL_KINDS) knows a row by: the
 * provider, with `-oauth` for a stored OAuth session. The table, not this code, says where its
 * key may go and what may be done with it.
 */
export function credentialKind(provider: string, authType: string | null | undefined): string {
  return authType === "oauth_token" ? `${provider}-oauth` : provider;
}

/** How the data plane presents the key: Anthropic API keys as `x-api-key`, the rest as bearer. */
export function presentsAs(provider: string, authType: string | undefined): "api-key" | "bearer" {
  return specOf(provider)?.xApiKey && authType !== "oauth_token" ? "api-key" : "bearer";
}
