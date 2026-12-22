/**
 * The run's answer and tool cards, filled in where claw-auth receives them.
 *
 * The runtime never sees the model's text: its result (a callback body or the SSE `done`
 * frame) and its tool cards (progress posts, SSE `invocation` frames) carry `⟦ref:r_…⟧`
 * markers. claw-auth fills them from the data plane (POST /v1/refs/reveal) before anything
 * stores or forwards them. The data plane opens only the model's answer text, and only in a run
 * with no browser key; never its reasoning, its tool-call arguments or a tool's result. A marker
 * it won't open is taken out of the answer's text (unless that would leave it empty) and kept on
 * tool cards, where a browser with the run's key can still open it.
 *
 * An MCP result's metadata (citation records, a write waiting for approval, generated files,
 * debug) reaches the runtime sealed as JSON, `{ sealedJson: marker }`: it only carries them. They
 * are opened here too, in every run, one encrypted to the browser included: claw-auth acts on
 * them (approval cards, files, the tool card's sources), as it did when they came plain.
 *
 * One writer: the result is still the runtime's, sent once; this only replaces markers in it.
 */

import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { citationIconKey, isSealedJson, sanitizeCitations, type Citation } from "xyne-claw-shared";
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

/** The texts of `ids` in `sessionId`'s data-plane run; null when the session has none. */
async function revealed(sessionId: string | undefined, ids: string[]): Promise<Record<string, string> | null> {
  const runId = sessionId ? await dataPlaneRunFor(sessionId) : null;
  if (!runId) return null;
  const texts: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += MAX_REFS) Object.assign(texts, await revealRefs(runId, ids.slice(i, i + MAX_REFS)));
  return texts;
}

const ONE_MARKER = /^⟦ref:(r_[0-9a-f]{24})⟧$/;

function sealedIds(v: unknown, out: Set<string>): Set<string> {
  if (isSealedJson(v)) {
    const id = ONE_MARKER.exec(v.sealedJson)?.[1];
    if (id) out.add(id);
  } else if (Array.isArray(v)) v.forEach((x) => sealedIds(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => sealedIds(x, out));
  return out;
}

function fillSealed(v: unknown, texts: Record<string, string>): unknown {
  if (isSealedJson(v)) {
    const text = texts[ONE_MARKER.exec(v.sealedJson)?.[1] ?? ""];
    if (text === undefined) return v;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return v;
    }
  }
  if (Array.isArray(v)) return v.map((x) => fillSealed(x, texts));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillSealed(x, texts)]));
  return v;
}

/** The brand-icon key on each opened citation, as the runtime stamps its own (claw citations.ts). */
function stampIconKeys(v: unknown): void {
  if (Array.isArray(v)) return v.forEach(stampIconKeys);
  if (!v || typeof v !== "object") return;
  const citations = (v as { citations?: unknown }).citations;
  if (Array.isArray(citations)) {
    for (const c of citations) {
      if (!c || typeof c !== "object" || isSealedJson(c)) continue;
      const citation = c as Citation;
      if (!citation.iconKey) {
        const key = citationIconKey(citation);
        if (key) citation.iconKey = key;
      }
    }
  }
  Object.values(v).forEach(stampIconKeys);
}

/**
 * `payload` with its sealed MCP metadata opened from `sessionId`'s data-plane run. Returned as
 * is when it has none. Throws when the data plane can't answer, so a callback can be retried.
 */
export async function openSealedJson<T>(sessionId: string | undefined, payload: T): Promise<T> {
  const ids = [...sealedIds(payload, new Set())];
  if (ids.length === 0) return payload;
  const texts = await revealed(sessionId, ids);
  if (!texts) {
    log.warn(`[reveal-answer] ${ids.length} sealed item(s) but no data-plane run for session=${sessionId ?? "?"}`);
    return payload;
  }
  const missing = ids.length - Object.keys(texts).length;
  if (missing > 0) log.warn(`[reveal-answer] ${missing} of ${ids.length} sealed item(s) not opened session=${sessionId}`);
  const out = fillSealed(payload, texts) as T;
  stampIconKeys(out);
  return out;
}

/**
 * `payload` with its markers filled from `sessionId`'s data-plane run. Returned as is when it
 * has none. Throws when the data plane can't answer, so a callback can be retried.
 */
export async function revealAnswer<T>(sessionId: string | undefined, payload: T): Promise<T> {
  const ids = markerIds(payload);
  if (ids.length === 0) return payload;
  const texts = await revealed(sessionId, ids);
  if (!texts) {
    log.warn(`[reveal-answer] ${ids.length} marker(s) but no data-plane run for session=${sessionId ?? "?"}`);
    return payload;
  }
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

const Answer = z.looseObject({ result: z.string().optional().catch(undefined), parts: z.array(z.unknown()).optional().catch(undefined) });

/**
 * The answer's text with the markers the data plane wouldn't open taken out: a tool result the
 * model quoted (never revealable) must not be posted as a raw marker. Tool cards keep theirs.
 * Only after the data plane answered (finishAnswer), and never down to an empty answer.
 */
function dropUnrevealed<T>(payload: T): T {
  const p = Answer.safeParse(payload);
  if (!p.success) return payload;
  const drop = (text: string) => (text.includes("⟦ref:") ? text.replace(MARKER, "") : text);
  const texts = [p.data.result, ...(p.data.parts ?? []).map((part) => TextPart.safeParse(part).data?.text)].filter((t): t is string => t !== undefined);
  if (!texts.some((t) => t.includes("⟦ref:")) || !texts.some((t) => drop(t).trim())) return payload;
  return {
    ...p.data,
    ...(p.data.result !== undefined ? { result: drop(p.data.result) } : {}),
    ...(p.data.parts ? { parts: p.data.parts.map((part) => { const text = TextPart.safeParse(part); return text.success ? { ...text.data, text: drop(text.data.text) } : part; }) } : {}),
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
  // Sealed MCP metadata opens in every run (pending actions, files, sources).
  let out = await openSealedJson(sessionId, payload);
  // The data plane sends a stopped block's words as markers: add them before filling.
  if (sessionId && Stopped.safeParse(out).success) {
    out = withUnfinished(out, await takeUnfinished(sessionId).catch(() => []));
  }
  // A transit run's answer stays markers: the browser opens it (lib/transit.ts).
  if (sessionId && (await isTransitRun(sessionId))) return out;
  const revealed = await revealAnswer(sessionId, out);
  // Markers left are ones the data plane wouldn't open, if it was asked (a run of the session).
  const asked = !!sessionId && !!(await dataPlaneRunFor(sessionId));
  return sanitizeAnswer(asked ? dropUnrevealed(revealed) : revealed);
}

/** A runtime post (a result, a progress update): the session it names, its tool card and file. */
const RuntimePost = z.object({ sessionId: z.string().optional().catch(undefined), toolInvocation: z.unknown().optional(), attachment: z.unknown().optional() });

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

/**
 * A tool card or a file: its sealed metadata opened and, outside a transit run, its markers
 * filled when the data plane answers; else kept as it came. Never throws.
 */
export async function revealProgress<T>(sessionId: string | undefined, payload: T): Promise<T> {
  try {
    const opened = await openSealedJson(sessionId, payload);
    if (sessionId && (await isTransitRun(sessionId))) return opened;
    return await revealAnswer(sessionId, opened);
  } catch (err) {
    log.warn(`[reveal-answer] tool card not revealed session=${sessionId ?? "?"}: ${errMsg(err)}`);
    return payload;
  }
}

/** For a progress route: fill the tool card and open the file in the body; progress is never held up by it. */
export async function revealProgressBody(req: Request, _res: Response, next: NextFunction): Promise<void> {
  await revealProgressPost(req.body);
  next();
}

/** A progress post's tool card and file, filled and opened in place (revealProgressBody). */
export async function revealProgressPost(body: unknown): Promise<void> {
  const post = RuntimePost.safeParse(body).data;
  if (post?.toolInvocation !== undefined) {
    (body as { toolInvocation: unknown }).toolInvocation = await revealProgress(post.sessionId, post.toolInvocation);
  }
  if (post?.attachment !== undefined) {
    (body as { attachment: unknown }).attachment = await revealProgress(post.sessionId, post.attachment);
  }
}

/** For a route that stores what the runtime reports and reads no answer (a delegated run's finish): open its sealed metadata. */
export async function openSealedBody(req: Request, res: Response, next: NextFunction): Promise<void> {
  const sessionId = RuntimePost.safeParse(req.body).data?.sessionId;
  try {
    req.body = await openSealedJson(sessionId, req.body as unknown);
    next();
  } catch (err) {
    log.error(`[reveal-answer] sealed metadata not opened session=${sessionId ?? "?"}: ${errMsg(err)}`);
    res.status(503).json({ success: false, error: "Could not read the run from the data plane" });
  }
}
