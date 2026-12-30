/**
 * The run's answer, as claw-auth stores it and as it delivers it.
 *
 * The runtime never sees the model's text: its result (a callback body or the SSE `done`
 * frame) and its tool cards carry `⟦ref:r_…⟧` markers, and an MCP result's metadata (citation
 * records, a write waiting for approval, generated files, debug) comes sealed as JSON,
 * `{ sealedJson: marker }`. claw-auth stores them so (storedAnswer): a browser with the run's key
 * opens them. Tool cards are stored and forwarded as they came.
 *
 * Only the copy claw-auth delivers before it acks the result (revealForDelivery: a post to
 * Spaces, an SSE `done`, files to upload) is filled from the data plane (POST /v1/refs/reveal),
 * in memory. The data plane opens the model's answer text only in a run with no browser key, and
 * never its reasoning, its tool-call arguments or a tool's result. A marker it won't open is
 * taken out of the delivered answer's text (unless that would leave it empty).
 */

import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { citationIconKey, sanitizeCitations, type Citation } from "xyne-claw-shared";
import { ANSWER_NOT_KEPT, REF_MARKER_RE, REF_MARKER_START, collectRefMarkers, fillRefMarkers, fillSealedJson, isSealedJson, sealedJsonIds } from "xyne-claw-shared/text-refs";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { DataPlaneError, dataPlaneRunFor, isTransitRun, revealRefs } from "./data-plane.js";
import { agentRunRepository } from "../repositories/agentRunRepository.js";
import { answerWithFiles, noteFiles, ownFiles } from "./delivered-files.js";
import { takeUnfinished, type ReplyDelta } from "./data-plane-reply.js";

const log = createLogger("reveal-answer");

const MAX_REFS = 500;
/** Sealed files opened in one call: each is up to 7 MiB in base64, a reply at most 64 MiB. */
const MAX_FILES = 5;

/** The texts of `ids` in `sessionId`'s data-plane run; null when the session has none. */
async function revealed(sessionId: string | undefined, ids: string[], batch = MAX_REFS): Promise<Map<string, string> | null> {
  const runId = sessionId ? await dataPlaneRunFor(sessionId) : null;
  if (!runId) return null;
  const texts = new Map<string, string>();
  for (let i = 0; i < ids.length; i += batch) for (const [id, text] of Object.entries(await revealRefs(runId, ids.slice(i, i + batch)))) texts.set(id, text);
  return texts;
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
 * `value` with its reference markers filled from the data-plane run `runId`, in memory: a plan
 * card repainted from the markers an earlier run left. Undefined when any marker stays closed
 * (the run's window has passed) or the data plane can't answer.
 */
export async function revealForRun<T>(runId: string, value: T): Promise<T | undefined> {
  const ids = collectRefMarkers(value);
  if (!ids.length) return value;
  const texts = await revealRefs(runId, ids).catch(() => null);
  return texts && Object.keys(texts).length === ids.length ? fillRefMarkers(value, new Map(Object.entries(texts))) : undefined;
}

/**
 * `payload` with its sealed MCP metadata opened from `sessionId`'s data-plane run. Returned as
 * is when it has none. Throws when the data plane can't answer, so a callback can be retried.
 */
export async function openSealedJson<T>(sessionId: string | undefined, payload: T): Promise<T> {
  const ids = [...sealedJsonIds(payload)];
  if (ids.length === 0) return payload;
  const files = sealedJsonIds((payload as { attachments?: unknown } | null)?.attachments);
  const texts = await revealed(sessionId, ids.filter((id) => !files.has(id)));
  for (const [id, text] of (texts && (await revealed(sessionId, [...files], MAX_FILES))) ?? []) texts!.set(id, text);
  if (!texts) {
    log.warn(`[reveal-answer] ${ids.length} sealed item(s) but no data-plane run for session=${sessionId ?? "?"}`);
    return payload;
  }
  const missing = ids.length - texts.size;
  if (missing > 0) log.warn(`[reveal-answer] ${missing} of ${ids.length} sealed item(s) not opened session=${sessionId}`);
  const out = fillSealedJson(payload, texts) as T;
  stampIconKeys(out);
  return out;
}

/**
 * `payload` with its markers filled from `sessionId`'s data-plane run. Returned as is when it
 * has none. Throws when the data plane can't answer, so a callback can be retried.
 */
export async function revealAnswer<T>(sessionId: string | undefined, payload: T): Promise<T> {
  const ids = collectRefMarkers(payload);
  if (ids.length === 0) return payload;
  const texts = await revealed(sessionId, ids);
  if (!texts) {
    log.warn(`[reveal-answer] ${ids.length} marker(s) but no data-plane run for session=${sessionId ?? "?"}`);
    return payload;
  }
  const missing = ids.length - texts.size;
  if (missing > 0) log.warn(`[reveal-answer] ${missing} of ${ids.length} marker(s) not revealed session=${sessionId}`);
  return fillRefMarkers(payload, texts);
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
 * Only after the data plane answered (revealForDelivery), and never down to an empty answer.
 */
function dropUnrevealed<T>(payload: T): T {
  const p = Answer.safeParse(payload);
  if (!p.success) return payload;
  const drop = (text: string) => (text.includes(REF_MARKER_START) ? text.replace(REF_MARKER_RE, "") : text);
  const texts = [p.data.result, ...(p.data.parts ?? []).map((part) => TextPart.safeParse(part).data?.text)].filter((t): t is string => t !== undefined);
  if (!texts.some((t) => t.includes(REF_MARKER_START)) || !texts.some((t) => drop(t).trim())) return payload;
  return {
    ...p.data,
    ...(p.data.result !== undefined ? { result: drop(p.data.result) } : {}),
    ...(p.data.parts ? { parts: p.data.parts.map((part) => { const text = TextPart.safeParse(part); return text.success ? { ...text.data, text: drop(text.data.text) } : part; }) } : {}),
  } as T;
}

const Responses = z.looseObject({ pendingResponses: z.array(z.looseObject({ message: z.string() })) });

/** Delivered for a copilot reply that quoted a reference: the data plane never reveals one. */
export const SEALED_REPLY = "This reply quotes text that can only be opened in Claw.";

/** The copilot replies (submit-response) with the markers the data plane wouldn't open taken out; never a marker, never empty. */
function shownResponses<T>(payload: T): T {
  const p = Responses.safeParse(payload);
  if (!p.success || !p.data.pendingResponses.some((r) => r.message.includes(REF_MARKER_START))) return payload;
  const shown = (message: string) => (message.includes(REF_MARKER_START) ? message.replace(REF_MARKER_RE, "").trim() || SEALED_REPLY : message);
  return { ...p.data, pendingResponses: p.data.pendingResponses.map((r) => ({ ...r, message: shown(r.message) })) } as T;
}

const Unopened = z.looseObject({
  result: z.string().optional(),
  parts: z.array(z.unknown()).optional(),
  pendingResponses: z.array(z.looseObject({ message: z.string() })).optional(),
  twinDelivery: z.unknown().optional(),
});

/** Delivered to Spaces for an answer in markers whose run claw-auth no longer has: nothing can open them. */
export const RUN_CUT_OFF = "This reply was cut off by an update. Please send your message again.";

const marked = (v: unknown) => collectRefMarkers(v).length > 0;

/** For Spaces: a plan or question with a part that did not open is no card to post; the person is told instead. */
function withoutUnopenedCards<T>(payload: T): T {
  const p = Unopened.safeParse(payload);
  if (!p.success) return payload;
  const cards = (["pendingPlan", "pendingQuestions"] as const).filter((k) => marked(p.data[k]));
  if (cards.length === 0) return payload;
  const rest = { ...p.data };
  for (const k of cards) delete rest[k];
  return { ...rest, result: [rest.result?.trim(), RUN_CUT_OFF].filter(Boolean).join("\n\n") } as T;
}

function withoutRun<T>(payload: T): T {
  const p = Unopened.safeParse(payload);
  if (!p.success) return sanitizeAnswer(payload);
  const { twinDelivery, pendingResponses, ...rest } = p.data;
  const cut = marked([rest.result, rest.parts]);
  return sanitizeAnswer({
    ...rest,
    ...(cut ? { result: RUN_CUT_OFF, parts: [] } : {}),
    ...(pendingResponses ? { pendingResponses: pendingResponses.map((r) => (marked(r.message) ? { ...r, message: RUN_CUT_OFF } : r)) } : {}),
    // A draft with a part missing is no draft: the twin says nothing.
    ...(twinDelivery !== undefined && !marked(twinDelivery) ? { twinDelivery } : {}),
  }) as T;
}

const WithFiles = z.looseObject({ attachments: z.array(z.unknown()) });

/** An answer without the files that did not open: one has no name or bytes, and would fail the upload of the rest. */
function dropUnopenedFiles<T>(payload: T): T {
  const p = WithFiles.safeParse(payload);
  if (!p.success || !p.data.attachments.some(isSealedJson)) return payload;
  const attachments = p.data.attachments.filter((a) => !isSealedJson(a));
  return noteFiles({ ...p.data, attachments } as T, `_${p.data.attachments.length - attachments.length} file(s) could not be attached._`);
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

/** The run's result as it is stored: as it came, with a stopped run's unfinished blocks (markers) added. */
export async function storedAnswer<T>(sessionId: string | undefined, payload: T): Promise<T> {
  if (!sessionId || !Stopped.safeParse(payload).success) return payload;
  return withUnfinished(payload, await takeUnfinished(sessionId).catch(() => []));
}

/**
 * The stored result as it is delivered, in memory only: sealed MCP metadata opened (pending
 * actions, files, sources), and outside a transit run its markers filled and citations checked.
 * Large files are opened, or with `keepFiles` stay named, for a result that goes to Spaces.
 * Throws when the data plane can't answer, so a callback can be retried.
 */
export async function revealForDelivery<T>(sessionId: string | undefined, payload: T, { keepFiles = false } = {}): Promise<T> {
  let out = await ownFiles(sessionId, dropUnopenedFiles(await openSealedJson(sessionId, payload)));
  if (!keepFiles) out = await answerWithFiles(out);
  // A transit run's answer stays markers: the browser opens it (lib/transit.ts).
  if (sessionId && (await isTransitRun(sessionId))) return out;
  const revealed = await revealAnswer(sessionId, out);
  // Markers left are ones the data plane wouldn't open, if it was asked (a run of the session).
  const asked = !!sessionId && !!(await dataPlaneRunFor(sessionId));
  if (!asked) return keepFiles ? withoutRun(withoutUnopenedCards(revealed)) : sanitizeAnswer(revealed);
  const shown = shownResponses(dropUnrevealed(revealed));
  return sanitizeAnswer(keepFiles ? withoutUnopenedCards(shown) : shown);
}

/** A runtime post (a result): the session it names, and for a finished run's replayed answer the one it was sealed in. */
const RuntimePost = z.object({ sessionId: z.string().optional().catch(undefined), answerSession: z.string().optional().catch(undefined) });

/**
 * A stored result post as it is delivered (revealForDelivery). A replayed answer is opened from
 * the attempt of the same run that wrote it; one that can't be opened any more says so.
 */
export async function deliveredPost<T>(payload: T, opts?: { keepFiles?: boolean }): Promise<T> {
  const { sessionId, answerSession } = RuntimePost.safeParse(payload).data ?? {};
  if (!sessionId || !answerSession) return revealForDelivery(sessionId, payload, opts);
  const from = answerSession === sessionId || (await agentRunRepository.isSameRun(sessionId, answerSession)) ? answerSession : sessionId;
  const delivered = await revealForDelivery(from, payload, opts).catch((err: unknown) => {
    if (err instanceof DataPlaneError && err.reason === "run-expired") return payload;
    throw err;
  });
  const lost = Answer.safeParse(delivered).data?.result?.includes(REF_MARKER_START) && !(await isTransitRun(from));
  return lost ? { ...delivered, result: ANSWER_NOT_KEPT } : delivered;
}

/**
 * For a result route: `req.body` becomes the stored copy and `res.locals.delivered` the delivered
 * one, both before the handler acks; 503 so the runtime retries.
 */
export const revealAnswerBody = (req: Request, res: Response, next: NextFunction): Promise<void> => revealBody(req, res, next, false);

/** revealAnswerBody for a result that goes to Spaces: its large files stay named (delivered-files.ts). */
export const revealAnswerKeepFiles = (req: Request, res: Response, next: NextFunction): Promise<void> => revealBody(req, res, next, true);

async function revealBody(req: Request, res: Response, next: NextFunction, keepFiles: boolean): Promise<void> {
  const sessionId = RuntimePost.safeParse(req.body).data?.sessionId;
  try {
    req.body = await storedAnswer(sessionId, req.body as unknown);
    res.locals["delivered"] = await deliveredPost(req.body as unknown, { keepFiles });
    next();
  } catch (err) {
    log.error(`[reveal-answer] session=${sessionId ?? "?"}: ${errMsg(err)}`);
    res.status(503).json({ success: false, error: "Could not read the answer from the data plane" });
  }
}
