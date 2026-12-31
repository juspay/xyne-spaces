import { createLogger } from "./logger.js";
import { errorForLog } from "xyne-claw-shared";
import { metric } from "./metrics.js";
import { recordJudgeExchange } from "./judge-trace.js";
import { llmJudgeConfig, llmJudgePost } from "./judge-llm.js";
import { recordChatCompletion } from "./llm-usage.js";
import { currentDataPlaneRun, decideClassifier } from "./data-plane.js";
import { internalFetch } from "./safe-fetch.js";

const log = createLogger("xor");

export type XorQuestion =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] }
  | { type: "value"; instructions: string; dtype: "string" | "int" | "float"; pattern?: string };

export interface XorAnswer {
  type: string;
  noul?: number;
  choice?: string;
  probabilities?: Record<string, number>;
  score?: number;
  value?: string | number | null;
  confidence?: number;
}

export interface XorRequest {
  state: string;
  questions: Record<string, XorQuestion>;
  purpose: string;
  images?: string[] | undefined;
  signal?: AbortSignal | undefined;
  model?: string | undefined;
  cache?: boolean | undefined;
  /** A dedicated key: xor is called directly with it, never through the data plane. */
  apiKey?: string | undefined;
  /** Whose places the call takes (LANES); by default the shared ones. */
  lane?: keyof typeof LANES | undefined;
}

const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function isImageDataUrl(value: string): boolean {
  return IMAGE_DATA_URL.test(value);
}

export type XorAsk = (req: XorRequest) => Promise<Record<string, XorAnswer> | null>;

function env(...names: string[]): string {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return "";
}

export const XOR_TIMEOUT_MS = Math.max(200, Number(env("XOR_TIMEOUT_MS", "JEV_TIMEOUT_MS") || 10_000));
const DEFAULT_BATCH = Math.min(Math.max(Number(env("XOR_BATCH", "JEV_BATCH") || 50), 1), 100);

function xorModel(): string {
  return env("XOR_MODEL", "OUR_NORMAL_JEV_MODEL") || "xor-latest";
}

export function xorConfig(apiKey?: string): { backend: "xor" | "llm"; url: string; key: string; model: string; timeoutMs: number; direct: boolean } {
  if (!apiKey && env("XOR_BACKEND", "JUDGE_BACKEND").toLowerCase() === "llm") {
    const llm = llmJudgeConfig();
    return { backend: "llm", url: llm.url, key: llm.key, model: llm.model, timeoutMs: Math.min(XOR_TIMEOUT_MS, llm.timeoutMs), direct: false };
  }
  const litellm = env("LITELLM_URL").replace(/\/$/, "").replace(/\/v1$/, "");
  const url = (env("XOR_URL", "OUR_NORMAL_JEV_URL", "OUR_JEV_URL") || (litellm ? `${litellm}/v1/decisions` : "")).replace(/\/v1\/systemone\/?$/, "/v1/decisions");
  const model = xorModel();
  return {
    backend: "xor",
    url,
    key: apiKey || env("XOR_API_KEY", "OUR_NORMAL_JEV_API_KEY", "OUR_JEV_API_KEY", "LITELLM_API_KEY"),
    model: url.endsWith("/v1/decisions") && model === "jev-latest" ? "xor-latest" : model,
    timeoutMs: XOR_TIMEOUT_MS,
    direct: Boolean(apiKey),
  };
}

export function xorVisionConfig(): { url: string; model: string } {
  const base = xorConfig().url;
  const derived = base ? base.replace(/\/v1\/systemone(-custom)?\/?$/, "/v1/decisions") : "";
  return {
    url: env("XOR_VISION_URL") || (derived.endsWith("/v1/decisions") ? derived : ""),
    model: env("XOR_VISION_MODEL") || "xor-omni",
  };
}

/** Under the data plane the classifier runs there, with the run's sealed key (data-plane.ts). */
export function xorEnabled(): boolean {
  const run = currentDataPlaneRun();
  if (run) return Boolean(run.classifierCredentialRef);
  const cfg = xorConfig();
  return Boolean(cfg.url && cfg.key && cfg.model);
}

export function xorThreshold(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) ? raw : fallback;
}

export function normaliseScores(
  answers: Record<string, XorAnswer>,
  questions: Record<string, XorQuestion>,
): Record<string, XorAnswer> {
  const out: Record<string, XorAnswer> = {};
  for (const [id, a] of Object.entries(answers)) {
    const q = questions[id];
    if (a?.type !== "score" || q?.type !== "score" || q.criteria.length < 2) {
      out[id] = a;
      continue;
    }
    const top = q.criteria.length - 1;
    const probs = a.probabilities ? Object.entries(a.probabilities) : [];
    const levelProbs = probs.filter(([k, p]) => /^\d+$/.test(k) && typeof p === "number");
    let score: number | undefined;
    if (levelProbs.length > 0) {
      const mass = levelProbs.reduce((n, [, p]) => n + p, 0);
      if (mass > 0) score = levelProbs.reduce((n, [k, p]) => n + Number(k) * p, 0) / mass / top;
    }
    if (score === undefined && typeof a.score === "number") score = a.score > 1 ? a.score / top : a.score;
    out[id] = score === undefined ? a : { ...a, score: Math.min(1, Math.max(0, score)) };
  }
  return out;
}

async function post(
  cfg: ReturnType<typeof xorConfig>,
  state: string,
  questions: Record<string, XorQuestion>,
  signal: AbortSignal,
  images: string[],
  modelOverride?: string,
): Promise<Record<string, XorAnswer>> {
  const run = cfg.direct ? undefined : currentDataPlaneRun();
  if (run) {
    if (images.length > 0) throw new Error("images are not sent through the data plane");
    const answers = await decideClassifier<XorAnswer>(run, { state, questions, model: modelOverride || xorModel() }, signal);
    return normaliseScores(answers, questions);
  }
  if (cfg.backend === "llm") {
    if (images.length > 0) throw new Error("llm backend cannot read images");
    return llmJudgePost(state, questions, signal);
  }
  const needsOmni = images.length > 0 || Object.values(questions).some((q) => q.type === "value");
  const vision = needsOmni ? xorVisionConfig() : null;
  if (vision && !vision.url) throw new Error(images.length > 0 ? "no image-capable xor endpoint (set XOR_VISION_URL)" : "no value-capable xor endpoint (set XOR_VISION_URL)");
  const model = modelOverride || (vision ? vision.model : cfg.model);
  const startedAt = Date.now();
  const res = await internalFetch(vision ? vision.url : cfg.url, {
    method: "POST",
    signal,
    headers: { Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ state, model, questions, ...(images.length > 0 ? { images } : {}) }),
  });
  if (!res.ok) throw new Error(`xor ${res.status}`);
  const body = (await res.json()) as { answers?: Record<string, XorAnswer> };
  recordChatCompletion("xor", model, body, { startedAt });
  return normaliseScores(body.answers ?? {}, questions);
}

export const XOR_CACHED = Symbol("xorCached");

const CACHE_TTL_MS = Number(process.env["XOR_CACHE_TTL_MS"] ?? 600_000);
const CACHE_MAX = 2_000;
const cache = new Map<string, { at: number; answers: Record<string, XorAnswer> }>();

const FNV_SEEDS = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b];
const MAX_KEY_CHARS = 12_000_000;

function fnv1a128(text: string): string {
  const h = [...FNV_SEEDS];
  const n = Math.min(text.length, MAX_KEY_CHARS);
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    for (let k = 0; k < 4; k++) h[k] = Math.imul(h[k]! ^ (c + k), 0x01000193) >>> 0;
  }
  return h.map((x) => x.toString(36)).join(".");
}

export function cacheKey(url: string, model: string | undefined, state: string, questions: Record<string, XorQuestion>, images: string[]): string | null {
  const text = JSON.stringify([url, model ?? "", state, questions, images]);
  if (text.length > MAX_KEY_CHARS) return null;
  return `${text.length}:${fnv1a128(text)}`;
}

function cacheGet(key: string): Record<string, XorAnswer> | null {
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  if (Date.now() - hit.at > CACHE_TTL_MS) return null;
  cache.set(key, hit);
  return hit.answers;
}

function cachePut(key: string, answers: Record<string, XorAnswer>): void {
  if (CACHE_TTL_MS <= 0) return;
  cache.set(key, { at: Date.now(), answers });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

export function clearXorCache(): void {
  cache.clear();
}

export function isCachedAnswer(answers: Record<string, XorAnswer> | null): boolean {
  return Boolean(answers && (answers as Record<symbol, unknown>)[XOR_CACHED]);
}

interface Lane {
  max: number;
  active: number;
  waiting: Array<() => void>;
}
const lane = (places: string | undefined): Lane => ({ max: Math.max(1, Math.floor(Number(places)) || 16), active: 0, waiting: [] });
/** The places for calls at the same time. The check on web addresses has its own, so others never hold it up. */
const LANES = {
  shared: lane(process.env["XOR_MAX_CONCURRENCY"]),
  egress: lane(process.env["XOR_EGRESS_CONCURRENCY"]),
};

/** A place in `lane`, or throws once `signal` ends the wait. */
async function acquire(lane: Lane, signal: AbortSignal): Promise<() => void> {
  if (lane.active < lane.max) lane.active += 1;
  else {
    metric.count("xor_queued", {});
    // The one that leaves hands its place on, so `active` stays.
    await new Promise<void>((resolve, reject) => {
      const go = (): void => {
        signal.removeEventListener("abort", stop);
        resolve();
      };
      const stop = (): void => {
        lane.waiting.splice(lane.waiting.indexOf(go), 1);
        reject(new Error("no free place"));
      };
      if (signal.aborted) return reject(new Error("no free place"));
      lane.waiting.push(go);
      signal.addEventListener("abort", stop, { once: true });
    });
  }
  return () => {
    const next = lane.waiting.shift();
    if (next) next();
    else lane.active -= 1;
  };
}

export function xorInFlight(): { active: number; waiting: number; max: number } {
  const { active, waiting, max } = LANES.shared;
  return { active, waiting: waiting.length, max };
}

async function postWithRetry(...args: Parameters<typeof post>): Promise<Record<string, XorAnswer>> {
  try {
    return await post(...args);
  } catch (err) {
    if (!(err instanceof Error) || err.message !== "xor 429" || args[3].aborted) throw err;
    metric.count("xor_rate_limited", {});
    await new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 400)));
    return post(...args);
  }
}

export async function xor(req: XorRequest): Promise<Record<string, XorAnswer> | null> {
  const { state, questions, purpose, signal } = req;
  const images = req.images ?? [];
  const cfg = xorConfig(req.apiKey);
  if (!(cfg.direct ? Boolean(cfg.url && cfg.model) : xorEnabled()) || !state.trim() || Object.keys(questions).length === 0) return null;
  if (images.some((img) => !isImageDataUrl(img))) {
    log.warn(`[xor] ${purpose} refused: images must be base64 image data URLs`);
    return null;
  }
  const count = Object.keys(questions).length;
  const started = Date.now();
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  const record = (ms: number, answers: Record<string, XorAnswer> | null, error?: string): void =>
    recordJudgeExchange({
      backend: cfg.backend,
      purpose,
      ms,
      questions: count,
      ok: answers !== null,
      state: images.length > 0 ? `${state}\n[${images.length} image(s) attached]` : state,
      questionSpec: questions,
      answers,
      ...(error ? { error } : {}),
      at: new Date(started).toISOString(),
    });
  const key = req.cache && cfg.backend === "xor" ? cacheKey(cfg.url, req.model, state, questions, images) : null;
  const cached = key ? cacheGet(key) : null;
  if (cached) {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    metric.count("xor_cache_hit", { purpose });
    record(0, cached);
    return Object.defineProperty({ ...cached }, XOR_CACHED, { value: true, enumerable: false });
  }
  let release: (() => void) | null = null;
  try {
    release = await acquire(LANES[req.lane ?? "shared"], controller.signal);
    const answers = await postWithRetry(cfg, state, questions, controller.signal, images, req.model);
    if (key) cachePut(key, answers);
    const elapsed = Date.now() - started;
    metric.observe("xor_ms", elapsed, { purpose, backend: cfg.backend, result: "ok", questions: count, images: images.length });
    record(elapsed, answers);
    return answers;
  } catch (err) {
    const elapsed = Date.now() - started;
    const reason = controller.signal.aborted ? "timeout" : "error";
    const msg = err instanceof Error ? err.message : String(err);
    metric.count("xor_failed", { purpose, backend: cfg.backend, reason });
    record(elapsed, null, `${reason}: ${msg}`);
    log.warn(`[xor] ${purpose} unavailable after ${elapsed}ms (${reason}: ${errorForLog(err)}) — caller falls back`);
    return null;
  } finally {
    release?.();
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface XorScoreRequest<T> {
  state: string;
  items: readonly T[];
  purpose: string;
  key: (item: T) => string;
  instructions: (item: T) => string;
  batch?: number;
  max?: number;
  signal?: AbortSignal | undefined;
}

export async function xorScoreItems<T>(req: XorScoreRequest<T>): Promise<Map<string, number> | null> {
  if (!xorEnabled() || !req.state.trim() || req.items.length === 0) return null;
  const pool = req.max ? req.items.slice(0, req.max) : req.items;
  const size = Math.min(Math.max(req.batch ?? DEFAULT_BATCH, 1), 100);
  const batches: T[][] = [];
  for (let i = 0; i < pool.length; i += size) batches.push(pool.slice(i, i + size));
  const results = await Promise.all(
    batches.map(async (group) => {
      const questions = Object.fromEntries(
        group.map((item, i) => [`i${i}`, { type: "noul" as const, instructions: req.instructions(item) }]),
      );
      const answers = await xor({ state: req.state, questions, purpose: req.purpose, signal: req.signal });
      if (!answers) return null;
      const part = new Map<string, number>();
      group.forEach((item, i) => {
        const v = answers[`i${i}`]?.noul;
        if (typeof v === "number") part.set(req.key(item), v);
      });
      return part;
    }),
  );
  if (results.every((r) => r === null)) return null;
  const scores = new Map<string, number>();
  for (const part of results) if (part) for (const [k, v] of part) scores.set(k, v);
  return scores;
}
