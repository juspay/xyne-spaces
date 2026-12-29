import { LITELLM, litellmEndpoint } from "./config.js";
import { internalFetch } from "./safe-fetch.js";

/** Models the user can actually USE on the platform's LiteLLM key.
 *
 * `/v1/models` lists what the key can *see*, not what it can *call* — paid
 * external models (vertex_ai/openai) are budget-blocked on this proxy, and
 * embeddings aren't chat models. `/model/info` exposes each model's provider,
 * so we keep only the internal self-hosted (`hosted_vllm`) chat models — the
 * ones with no budget gate. Falls back to `/v1/models` (minus embeddings) if
 * `/model/info` is unavailable. */
let lastGoodModels: string[] | null = null;

export async function listPlatformModels(): Promise<string[]> {
  if (!LITELLM.apiKey) return [];
  const headers = { Authorization: `Bearer ${LITELLM.apiKey}` };
  try {
    const res = await internalFetch(litellmEndpoint("/model/info"), { headers, signal: AbortSignal.timeout(15_000) });
    if (res.ok) {
      const data = (await res.json()) as {
        data?: Array<{ model_name?: unknown; litellm_params?: { custom_llm_provider?: unknown } }>;
      };
      const usable = new Set<string>();
      for (const m of data.data ?? []) {
        const name = typeof m.model_name === "string" ? m.model_name : "";
        const prov = typeof m.litellm_params?.custom_llm_provider === "string" ? m.litellm_params.custom_llm_provider : "";
        if (name && prov === "hosted_vllm" && !/embed/i.test(name)) usable.add(name);
      }
      if (usable.size > 0) {
        lastGoodModels = [...usable].sort();
        return lastGoodModels;
      }
    }
  } catch {
    /* fall through */
  }
  // /model/info failed this time. Serve the last good FILTERED list rather than
  // the raw /v1/models visibility dump — the raw list contains budget-blocked
  // external models, and falling back to it made different dropdowns (fetched
  // at different moments) show different model sets.
  if (lastGoodModels) return lastGoodModels;
  // /model/info is now 403-blocked at the gateway, so the provider-metadata
  // filter can't run. Fall back to an env-seeded allowlist of known-usable
  // models, intersected with the live /v1/models visibility list (so removed
  // models drop out). Tune with EVAL_USABLE_MODELS (comma-separated).
  const allowlist = (process.env["EVAL_USABLE_MODELS"] ??
    "claude-haiku-4-5-20251001,gemini-3-flash-preview,glm-flash-experimental,kimi-latest,minimaxai/minimax-m2,open-fast,open-large")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  try {
    const res = await internalFetch(litellmEndpoint("/v1/models"), { headers, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return allowlist.sort();
    const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const visible = new Set(
      (data.data ?? []).map((m) => (typeof m.id === "string" ? m.id : "")).filter(Boolean),
    );
    const usable = allowlist.filter((m) => visible.has(m));
    lastGoodModels = (usable.length > 0 ? usable : allowlist).sort();
    return lastGoodModels;
  } catch {
    return allowlist.sort();
  }
}
