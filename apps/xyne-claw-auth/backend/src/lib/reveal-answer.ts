/**
 * The run's answer and tool cards, filled in where claw-auth receives them.
 *
 * The runtime never sees the model's text: its result (a callback body or the SSE `done`
 * frame) and its tool cards (progress posts, SSE `invocation` frames) carry `⟦ref:r_…⟧`
 * markers. claw-auth fills them from the data plane (POST /v1/refs/reveal) before anything
 * stores or forwards them. The data plane opens only what the session's own run produced:
 * the model's text and tool-call arguments, and the MCP output claw-auth itself served. A
 * marker for an input or for what the runtime put (sandbox output) stays as it is.
 *
 * One writer: the result is still the runtime's, sent once; this only replaces markers in it.
 */

import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { sanitizeCitations } from "xyne-claw-shared";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { dataPlaneRunFor, isTransitRun, revealRefs } from "./data-plane.js";
import { takeUnfinished, type ReplyDelta } from "./data-plane-reply.js";

const log = createLogger("reveal-answer");

const MARKER = /⟦ref:(r_[0-9a-f]{24})⟧/g;
const MAX_REFS = 500;

function markerIds(payload: unknown): string[] {
  return [...new Set([...JSON.stringify(payload ?? null).matchAll(MARKER)].map((m) => m[1]!))];
}

function fill(v: unknown, texts: Record<string, string>): unknown {
  if (typeof v === "string") return v.includes("⟦ref:") ? v.replace(MARKER, (m, id: string) => texts[id] ?? m) : v;
  if (Array.isArray(v)) return v.map((x) => fill(x, texts));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, texts)]));
  return v;
}

/**
 * `payload` with its markers filled from `sessionId`'s data-plane run. Returned as is when it
 * has none. Throws when the data plane can't answer, so a callback can be retried.
 */
export async function revealAnswer<T>(sessionId: string | undefined, payload: T): Promise<T> {
  const ids = markerIds(payload);
  if (ids.length === 0) return payload;
  const runId = sessionId ? await dataPlaneRunFor(sessionId) : null;
  if (!runId) {
    log.warn(`[reveal-answer] ${ids.length} marker(s) but no data-plane run for session=${sessionId ?? "?"}`);
    return payload;
  }
  const texts: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += MAX_REFS) Object.assign(texts, await revealRefs(runId, ids.slice(i, i + MAX_REFS)));
  const missing = ids.length - Object.keys(texts).length;
  if (missing > 0) log.warn(`[reveal-answer] ${missing} of ${ids.length} marker(s) not revealed session=${sessionId}`);
  return fill(payload, texts) as T;
}

const TextPart = z.looseObject({ type: z.literal("text"), text: z.string() });
/** A result to check: one with `citationTokens` (a data-plane run: the session's real tokens). */
const CheckableAnswer = z.looseObject({
  result: z.string(),
  citationTokens: z.array(z.string()),
  toolInvocations: z.array(z.looseObject({ result: z.unknown().optional() })).optional().catch(undefined),
  parts: z.array(z.unknown()).optional().catch(undefined),
});

/**
 * Check the answer's citations, as the runtime does when it holds the text: drop the tokens no
 * tool produced, normalize the malformed ones. The filled tool cards add this turn's.
 */
export function sanitizeAnswer<T>(payload: T): T {
  const p = CheckableAnswer.safeParse(payload);
  if (!p.success) return payload;
  const { result, citationTokens, toolInvocations, parts } = p.data;
  const clean = (text: string) => sanitizeCitations(text, toolInvocations, citationTokens);
  return {
    ...p.data,
    result: clean(result),
    ...(parts ? { parts: parts.map((part) => { const text = TextPart.safeParse(part); return text.success ? { ...text.data, text: clean(text.data.text) } : part; }) } : {}),
  } as T;
}

/** A run that stopped or failed: its answer may lack blocks the data plane holds. */
const Stopped = z.object({ status: z.enum(["cancelled", "failed"]) });
const StoppedAnswer = z.looseObject({
  result: z.string().optional().catch(undefined),
  parts: z.array(z.unknown()).catch([]),
});

/**
 * A stopped or failed run: the blocks that never finished, which the runtime never got a
 * marker for (it only gets one when the block ends), added to the answer and its parts. The
 * data plane sealed them when the reply stopped; they arrive as markers.
 */
function withUnfinished<T>(payload: T, unfinished: ReplyDelta[]): T {
  const p = StoppedAnswer.safeParse(payload);
  if (!p.success || unfinished.length === 0) return payload;
  const texts = unfinished.filter((u) => u.kind === "text").map((u) => u.text);
  return {
    ...p.data,
    ...(texts.length > 0 ? { result: [p.data.result ?? "", ...texts].filter((t) => t.trim()).join("\n\n") } : {}),
    parts: [...p.data.parts, ...unfinished.map((u) => ({ type: u.kind, id: u.partId, text: u.text }))],
  } as T;
}

/** The run's result as it is stored and forwarded: stopped words added, markers filled, citations checked. */
export async function finishAnswer<T>(sessionId: string | undefined, payload: T): Promise<T> {
  let out = payload;
  // The data plane sends a stopped block's words as markers: add them before filling.
  if (sessionId && Stopped.safeParse(out).success) {
    out = withUnfinished(out, await takeUnfinished(sessionId).catch(() => []));
  }
  // A transit run's answer stays markers: the browser opens it (lib/transit.ts).
  if (sessionId && (await isTransitRun(sessionId))) return out;
  return sanitizeAnswer(await revealAnswer(sessionId, out));
}

/** A runtime post (a result, a progress update): the session it names, and its tool card. */
const RuntimePost = z.object({ sessionId: z.string().optional().catch(undefined), toolInvocation: z.unknown().optional() });

/** For a result route: fill the body's markers before the handler reads it; 503 so the runtime retries. */
export async function revealAnswerBody(req: Request, res: Response, next: NextFunction): Promise<void> {
  const sessionId = RuntimePost.safeParse(req.body).data?.sessionId;
  try {
    req.body = await finishAnswer(sessionId, req.body as unknown);
    next();
  } catch (err) {
    log.error(`[reveal-answer] session=${sessionId ?? "?"}: ${errMsg(err)}`);
    res.status(503).json({ success: false, error: "Could not read the answer from the data plane" });
  }
}

/** A tool card: filled when the data plane answers, else kept with its markers. Never throws. */
export async function revealProgress<T>(sessionId: string | undefined, payload: T): Promise<T> {
  try {
    if (sessionId && (await isTransitRun(sessionId))) return payload;
    return await revealAnswer(sessionId, payload);
  } catch (err) {
    log.warn(`[reveal-answer] tool card not revealed session=${sessionId ?? "?"}: ${errMsg(err)}`);
    return payload;
  }
}

/** For a progress route: fill the tool card in the body; progress is never held up by it. */
export async function revealProgressBody(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const post = RuntimePost.safeParse(req.body).data;
  if (post?.toolInvocation !== undefined) {
    (req.body as { toolInvocation: unknown }).toolInvocation = await revealProgress(post.sessionId, post.toolInvocation);
  }
  next();
}
