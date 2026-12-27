/**
 * Checking a stored model key and listing its models, without claw-auth ever opening it: the data
 * plane makes the request (credentials/call, purpose "models") to the URL sealed with the key, with
 * the path and headers its kind's table gives (CLAW_CREDENTIAL_KINDS), and hands back the reply's
 * body. claw-auth only reads that body (a model list, not a secret). The provider's own error text
 * never comes back, only its status.
 */
import { createLogger } from "../logger.js";
import { HttpError } from "./http.js";
import { callCredential, DataPlaneError, type ConnectionActor } from "./data-plane.js";
import { effectiveLlmEndpoint, endpointOrigin, isLlmEndpointApproved } from "./llm-endpoints.js";
import type { CredentialScope } from "./provider-credential-scope.js";
import { credentialKind } from "./providers.js";

const log = createLogger("provider-verify");

export interface VerifiedModel {
  id: string;
  name: string;
}

export type ProviderVerification =
  | { ok: true; models: VerifiedModel[] }
  | { ok: false; kind: "rejected" | "unreachable"; message: string; status?: number };

export interface VerifyStoredInput {
  /** The person acting (the data plane's scope token owner). */
  actor: ConnectionActor;
  /** The stored credential, by its vault scope. */
  credential: CredentialScope;
  provider: string;
  baseUrl?: string | null;
  authType?: string | null;
}

const KEYLESS_PROVIDERS = new Set(["spaces"]);

export function providerNeedsKey(provider: string): boolean {
  return !KEYLESS_PROVIDERS.has(provider);
}

function providerLabel(provider: string): string {
  switch (provider) {
    case "claude":
      return "Anthropic";
    case "codex":
      return "OpenAI";
    case "copilot":
      return "GitHub Copilot";
    case "openrouter":
      return "OpenRouter";
    case "litellm":
      return "the LiteLLM gateway";
    default:
      return provider;
  }
}

const listOf = (payload: unknown, key: string): Array<Record<string, unknown>> => {
  const record = (payload ?? {}) as Record<string, unknown>;
  const rows = record[key];
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
};

const str = (value: unknown): string => (typeof value === "string" && value.trim().length > 0 ? value : "");

function toModels(rows: Array<Record<string, unknown>>, idKey: string, nameKey: string): VerifiedModel[] {
  const models: VerifiedModel[] = [];
  for (const row of rows) {
    const id = str(row[idKey]);
    if (!id) continue;
    models.push({ id, name: str(row[nameKey]) || id });
  }
  return models;
}

/** The models a provider's model-list reply names (its own shape per provider). */
export function modelsFrom(provider: string, authType: string | null | undefined, body: unknown): VerifiedModel[] {
  switch (provider) {
    case "claude":
      return toModels(listOf(body, "data"), "id", "display_name");
    case "codex":
      if (authType === "oauth_token") {
        return toModels(listOf(body, "models").filter((row) => row["visibility"] !== "hide" && row["visibility"] !== "none"), "slug", "display_name");
      }
      return toModels(listOf(body, "data"), "id", "id").filter((model) => /^(gpt-|o\d|chatgpt-)/i.test(model.id));
    case "copilot":
      return toModels(
        listOf(body, "data").filter((row) => {
          const capabilities = row["capabilities"] as Record<string, unknown> | undefined;
          return capabilities?.["type"] === "chat" && row["model_picker_enabled"] !== false;
        }),
        "id",
        "name",
      );
    default:
      return toModels(listOf(body, "data"), "id", "id");
  }
}

/**
 * The provider's model-list reply for a stored key, through the data plane. Throws
 * DataPlaneError when the data plane refuses (no such kind, purpose or credential).
 */
export async function storedModelList(input: VerifyStoredInput): Promise<{ ok: boolean; status: number; body?: unknown }> {
  return callCredential(input.actor, input.credential, credentialKind(input.provider, input.authType), "models");
}

/** Whether a stored key works, and its models. */
export async function verifyStoredCredential(input: VerifyStoredInput): Promise<ProviderVerification> {
  if (!providerNeedsKey(input.provider)) return { ok: true, models: [] };
  // The key goes only to an endpoint the credential's org approved (lib/llm-endpoints.ts).
  const endpoint = effectiveLlmEndpoint(input.provider, input.baseUrl, input.authType);
  if (!(await isLlmEndpointApproved(input.credential.org, endpoint))) {
    return { ok: false, kind: "rejected", message: `The LLM endpoint ${endpointOrigin(endpoint) ?? endpoint} is waiting for an org admin's approval.` };
  }
  const label = providerLabel(input.provider);
  let verification: ProviderVerification;
  try {
    const reply = await storedModelList(input);
    if (reply.ok) {
      verification = { ok: true, models: modelsFrom(input.provider, input.authType, reply.body) };
    } else if (reply.status >= 400 && reply.status < 500) {
      verification = { ok: false, kind: "rejected", status: reply.status, message: `${label} rejected this key (${reply.status}).` };
    } else {
      verification = { ok: false, kind: "unreachable", message: `Could not reach ${label} to check the key${reply.status ? ` (${reply.status})` : ""}. Try again.` };
    }
  } catch (err) {
    const status = err instanceof DataPlaneError ? err.status : 503;
    verification = status === 403 || status === 422
      ? { ok: false, kind: "rejected", message: `This ${label} key can't be checked here (${err instanceof DataPlaneError ? err.reason ?? status : status}).` }
      : { ok: false, kind: "unreachable", message: `Could not check the ${label} key right now. Try again.` };
  }
  log.info(`[verify] provider=${input.provider} authType=${input.authType ?? "api_key"} → ${verification.ok ? `ok (${verification.models.length} models)` : verification.kind}`);
  return verification;
}

/** A stored credential row, enough to list its models. */
export interface StoredModelSource {
  vaultScope: CredentialScope;
  baseUrl: string | null;
  authType: string | null;
}

/** The models a stored credential can use, listed by the data plane; throws with a message the user can read. */
export async function listStoredModels(actor: ConnectionActor, provider: string, row: StoredModelSource): Promise<VerifiedModel[]> {
  const v = await verifyStoredCredential({ actor, credential: row.vaultScope, provider, baseUrl: row.baseUrl, authType: row.authType });
  if (!v.ok) throw new HttpError(502, v.message);
  return v.models;
}

export function modelServedBy(models: VerifiedModel[], model: string | null | undefined): boolean {
  const wanted = model?.trim();
  if (!wanted || models.length === 0) return true;
  return models.some((candidate) => candidate.id === wanted);
}
