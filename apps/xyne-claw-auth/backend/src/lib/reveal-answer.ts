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
import { citationIconKey, sanitizeCitations, type Citation } from "xyne-claw-shared";
import { REF_MARKER_RE, REF_MARKER_START, collectRefMarkers, fillRefMarkers, fillSealedJson, isSealedJson, sealedJsonIds } from "xyne-claw-shared/text-refs";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { dataPlaneRunFor, isTransitRun, revealRefs } from "./data-plane.js";
import { answerWithFiles, namesFile, noteFiles, ownFiles } from "./delivered-files.js";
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
 * Only after the data plane answered (finishAnswer), and never down to an empty answer.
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

/**
 * The run's result as it is stored and forwarded: stopped words added, markers filled, citations
 * checked, large files opened. `keepFiles`: those stay named, for a result that goes to Spaces.
 */
export async function finishAnswer<T>(sessionId: string | undefined, payload: T, { keepFiles = false } = {}): Promise<T> {
  // Sealed MCP metadata opens in every run (pending actions, files, sources).
  let out = await ownFiles(sessionId, dropUnopenedFiles(await openSealedJson(sessionId, payload)));
  if (!keepFiles) out = await answerWithFiles(out);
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
export const revealAnswerBody = (req: Request, res: Response, next: NextFunction): Promise<void> => revealBody(req, res, next, false);

/** revealAnswerBody for a result that goes to Spaces: its large files stay named (delivered-files.ts). */
export const revealAnswerKeepFiles = (req: Request, res: Response, next: NextFunction): Promise<void> => revealBody(req, res, next, true);

async function revealBody(req: Request, res: Response, next: NextFunction, keepFiles: boolean): Promise<void> {
  const sessionId = RuntimePost.safeParse(req.body).data?.sessionId;
  try {
    req.body = await finishAnswer(sessionId, req.body as unknown, { keepFiles });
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
    const attachment = await revealProgress(post.sessionId, post.attachment);
    // A large file comes with the answer.
    if (namesFile(attachment)) delete (body as { attachment?: unknown }).attachment;
    else (body as { attachment: unknown }).attachment = attachment;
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
