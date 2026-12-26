/**
 * Thin HTTP client for claw's eval judge endpoints.
 *
 * Same "LLM-on-claw-only" invariant as goalJudgeClient: the LiteLLM key lives on
 * claw, so the semantic-match scoring and the model list go there over S2S.
 *
 * judge() returns `{ score: null, reasoning: "judge_unavailable" }` on any
 * failure so the caller records the turn as un-judged rather than fabricating a
 * score. listModels() returns [] on failure.
 */
import { CONFIG } from "../config.js";
import { runtimeAuthHeaders, serviceCallsConfigured } from "../lib/internal-call.js";
import { internalFetch } from "../lib/safe-fetch.js";

const JUDGE_TIMEOUT_MS = Number(process.env["EVAL_JUDGE_TIMEOUT_MS"] ?? 300_000);

export interface EvalJudgeRequest {
  expected: string;
  generated: string;
  message?: string | undefined;
  prompt?: string | undefined;
  model?: string | undefined;
  copilot?: { token: string; model: string } | undefined;
}

export interface EvalJudgeResult {
  score: number | null;
  reasoning: string;
}

export async function judgeEvalTurn(req: EvalJudgeRequest): Promise<EvalJudgeResult> {
  if (!serviceCallsConfigured()) {
    return { score: null, reasoning: "judge_unavailable" };
  }
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/eval-judge`;
  try {
    const requestBody = JSON.stringify(req);
    const res = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...runtimeAuthHeaders("POST", url, requestBody) },
      body: requestBody,
      signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { score: null, reasoning: "judge_unavailable" };
    }
    const data = (await res.json()) as { success?: boolean; score?: number | null; reasoning?: string };
    if (!data.success) return { score: null, reasoning: "judge_unavailable" };
    const score = typeof data.score === "number" ? data.score : null;
    return { score, reasoning: typeof data.reasoning === "string" ? data.reasoning : "" };
  } catch {
    return { score: null, reasoning: "judge_unavailable" };
  }
}

export interface ExtractedPair {
  message: string;
  expectedResponse: string;
  answered: boolean;
  answererRole: string;
  confidence: number;
  note: string;
}

/** Call claw's /eval-extract: select (query, response) pairs from a normalized
 *  thread. Returns [] on any failure (a thread we couldn't process yields no
 *  pairs, never junk). */
export async function extractEvalPairs(
  messages: Array<{ id: string; role: string; text: string }>,
  kind: "chat" | "email",
  model?: string,
  copilot?: { token: string; model: string },
): Promise<ExtractedPair[]> {
  if (!serviceCallsConfigured()) return [];
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/eval-extract`;
  try {
    const requestBody = JSON.stringify({ messages, kind, ...(model ? { model } : {}), ...(copilot ? { copilot } : {}) });
    const res = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...runtimeAuthHeaders("POST", url, requestBody) },
      body: requestBody,
      signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { success?: boolean; pairs?: ExtractedPair[] };
    if (!data.success || !Array.isArray(data.pairs)) return [];
    return data.pairs;
  } catch {
    return [];
  }
}

export interface EvalModelList {
  models: string[];
  defaultModel: string;
  judgeBackends: string[];
  judgeBackendLabels: Record<string, string>;
  optimizations: EvalOptimizationSwitch[];
}

export interface EvalOptimizationSwitch {
  key: string;
  summary: string;
  defaultOn: boolean;
}

const NO_EVAL_MODELS: EvalModelList = { models: [], defaultModel: "", judgeBackends: [], judgeBackendLabels: {}, optimizations: [] };

export async function listEvalModels(): Promise<EvalModelList> {
  if (!serviceCallsConfigured()) return { ...NO_EVAL_MODELS };
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/eval-models`;
  try {
    const res = await internalFetch(url, {
      headers: runtimeAuthHeaders("GET", url),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ...NO_EVAL_MODELS };
    const data = (await res.json()) as {
      success?: boolean;
      models?: string[];
      defaultModel?: string;
      judgeBackends?: string[];
      judgeBackendLabels?: Record<string, unknown>;
      optimizations?: unknown;
    };
    const optimizations: EvalOptimizationSwitch[] = [];
    for (const entry of Array.isArray(data.optimizations) ? data.optimizations : []) {
      const o = entry as Record<string, unknown> | null;
      if (o && typeof o["key"] === "string" && /^[a-z0-9_]{1,60}$/.test(o["key"])) {
        optimizations.push({
          key: o["key"],
          summary: typeof o["summary"] === "string" ? o["summary"] : "",
          defaultOn: o["defaultOn"] === true,
        });
      }
    }
    const judgeBackendLabels: Record<string, string> = {};
    for (const [id, label] of Object.entries(data.judgeBackendLabels ?? {})) {
      if (typeof label === "string") judgeBackendLabels[id] = label;
    }
    return {
      models: Array.isArray(data.models) ? data.models : [],
      defaultModel: typeof data.defaultModel === "string" ? data.defaultModel : "",
      judgeBackends: Array.isArray(data.judgeBackends)
        ? data.judgeBackends.filter((b): b is string => typeof b === "string")
        : [],
      judgeBackendLabels,
      optimizations,
    };
  } catch {
    return { ...NO_EVAL_MODELS };
  }
}
