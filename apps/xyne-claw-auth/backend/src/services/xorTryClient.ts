import type { DecideQuestion, WebEgressFinding, WebEgressJudge } from "xyne-claw-shared";
import { CONFIG } from "../config.js";
import { errMsg } from "../lib/errors.js";
import { runtimeAuthHeaders, serviceCallsConfigured } from "../lib/internal-call.js";
import { createLogger, createTraceId } from "../logger.js";
import { internalFetch } from "../lib/safe-fetch.js";

const logger = createLogger("xor-try-client", createTraceId());
const TIMEOUT_MS = 30_000;

export interface XorTryAnswer {
  value: string | number | boolean | null;
  confidence: number | null;
  unsure: boolean;
  ok?: boolean;
}

export type XorTryResult =
  | { ok: true; answers: Record<string, XorTryAnswer>; unavailable: boolean; ms: number }
  | { ok: false; status: number; error: string };

export async function tryChecksViaClaw(req: {
  questions: DecideQuestion[];
  item: { text?: string; image?: string };
  context?: string;
}): Promise<XorTryResult> {
  if (!serviceCallsConfigured()) return { ok: false, status: 503, error: "claw is not reachable from this deployment" };
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/xor-decide/try`;
  try {
    const res = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...runtimeAuthHeaders("POST", url) },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      error?: string;
      answers?: Record<string, XorTryAnswer>;
      unavailable?: boolean;
      ms?: number;
    };
    if (!res.ok || !data.success || !data.answers) {
      logger.warn("[xor-try-client] non-OK from claw", { status: res.status, error: data.error });
      return { ok: false, status: res.status >= 400 && res.status < 500 ? res.status : 502, error: data.error ?? "xor try failed" };
    }
    return { ok: true, answers: data.answers, unavailable: data.unavailable === true, ms: data.ms ?? 0 };
  } catch (err) {
    logger.error("[xor-try-client] call failed", { err: errMsg(err) });
    return { ok: false, status: 502, error: "xor try failed — claw did not answer" };
  }
}

/** Jev for webfetch: the runtime judges it with web-search's judge and key. Any failure means "could not answer". */
export const judgeWebEgressViaClaw: WebEgressJudge = async (texts, kind, timeoutMs) => {
  if (!serviceCallsConfigured()) return null;
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/web-egress/judge`;
  try {
    const res = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...runtimeAuthHeaders("POST", url) },
      body: JSON.stringify({ texts, kind, timeoutMs }),
      signal: AbortSignal.timeout(timeoutMs + 1_000),
    });
    const data = (await res.json().catch(() => ({}))) as { findings?: Array<WebEgressFinding | null> };
    return res.ok && data.findings?.length === texts.length ? data.findings : null;
  } catch (err) {
    logger.warn("[xor-try-client] web egress judge failed", { err: errMsg(err) });
    return null;
  }
};

export interface EvalModelSummary {
  model: string;
  overall: { labelled: number; correct: number; confidentWrong: number; unsure: number; accuracy: number; unsureRate: number };
  checks: Array<{ id: string; question: string; variantOf?: string; labelled: number; correct: number; confidentWrong: number; unsure: number; accuracy: number; unsureRate: number }>;
  meanMs: number;
  unavailable: number;
}

export interface EvalRegression {
  id: string;
  question: string;
  from: number;
  to: number;
  confidentWrongFrom: number;
  confidentWrongTo: number;
}

export type XorEvalResult =
  | { ok: true; report: { samples: number; models: EvalModelSummary[]; ranAt: string }; regressions: Array<{ model: string; regressions: EvalRegression[] }>; markdown: string }
  | { ok: false; status: number; error: string };

const EVAL_TIMEOUT_MS = 180_000;

export async function evalChecksViaClaw(req: {
  checks: DecideQuestion[];
  samples: Array<{ input: string; expected: Record<string, unknown> }>;
  compare?: string[];
  variants?: Record<string, string[]>;
  context?: string;
}): Promise<XorEvalResult> {
  if (!serviceCallsConfigured()) return { ok: false, status: 503, error: "claw is not reachable from this deployment" };
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/xor-decide/eval`;
  try {
    const res = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...runtimeAuthHeaders("POST", url) },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(EVAL_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string } & Partial<Extract<XorEvalResult, { ok: true }>>;
    if (!res.ok || !data.success || !data.report) {
      logger.warn("[xor-try-client] eval non-OK from claw", { status: res.status, error: data.error });
      return { ok: false, status: res.status >= 400 && res.status < 500 ? res.status : 502, error: data.error ?? "xor eval failed" };
    }
    return { ok: true, report: data.report, regressions: data.regressions ?? [], markdown: data.markdown ?? "" };
  } catch (err) {
    logger.error("[xor-try-client] eval call failed", { err: errMsg(err) });
    return { ok: false, status: 502, error: "xor eval failed — claw did not answer" };
  }
}
