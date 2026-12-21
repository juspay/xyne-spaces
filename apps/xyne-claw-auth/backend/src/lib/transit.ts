/**
 * Transit: a run's reply encrypted to the user's browser, so claw-auth only relays it
 * (xyne-claw-encryption docs/transit-keys.md). A run uses it when:
 *
 *   1. the browser asks: a frontend that can decrypt sends its transit public key in
 *      `x-claw-transit-key` (`<keyId>.<base64url P-256 point>`); the chat routes put it on the
 *      run as `transitKey`;
 *   2. the run's reply goes to that browser: never for Slack, a Spaces channel or thread,
 *      WhatsApp or email, which need plain text.
 *
 * Then claw-auth passes the key at run start, keeps the data plane's wrapped run key for the
 * browser (GET /runs/:sessionId/stream-keys), relays encrypted deltas, and stores the answer
 * and tool cards as markers, which the browser opens with POST /conversations/:id/open.
 * Every other run is unchanged.
 */
import type { Request } from "express";
import { z } from "zod";

const TRANSIT_KEY_HEADER = "x-claw-transit-key";
/**
 * The browser's device signature for this run or history open (`<deviceId>.<payload>.<sig>`,
 * the data plane's devices.rs checks it). Passed through unread.
 */
const DEVICE_SIGNATURE_HEADER = "x-claw-device-signature";

const KeyId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const Point = z.string().regex(/^[A-Za-z0-9_-]{86,88}$/);

/** A browser's transit key: an id and an uncompressed P-256 point (base64url). */
export const TransitKey = z.object({ id: KeyId, publicKey: Point });
export type TransitKey = z.infer<typeof TransitKey>;

export const DeviceSignature = z.string().max(4096).regex(/^[\w-]+\.[\w-]+\.[\w-]+$/);

/** `x-claw-transit-key: <keyId>.<point>`. */
const TransitKeyHeader = z
  .string()
  .transform((s) => s.split("."))
  .pipe(z.tuple([KeyId, Point]))
  .transform(([id, publicKey]) => ({ id, publicKey }));
const DeviceSignatureHeader = z.preprocess((v) => (Array.isArray(v) ? v[0] : v), DeviceSignature);

/** The browser request that started a run, for the data plane's audit lines. */
export const RunClient = z.object({ ip: z.union([z.ipv4(), z.ipv6()]), userAgent: z.string().max(512).optional() });
export type RunClient = z.infer<typeof RunClient>;

/**
 * A click on a card an agent posted: the action chosen and the values the browser sent with it,
 * unchanged (the device signature names the SHA-256 of their canonical JSON; the data plane
 * derives it again from these).
 */
export const CardClick = z.object({ action: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/), values: z.record(z.string(), z.unknown()) });
export type CardClick = z.infer<typeof CardClick>;

/** The longest `sealed` field a chat turn carries (base64url characters). */
export const MAX_SEALED_TASK_CHARS = 256 * 1024;

/**
 * A chat turn's task as the browser sealed it to the data plane's intake key
 * (credentials/intake-key, relayed by GET /agent-chat/:slug/task-intake): `epk` the browser's
 * one-time P-256 point, `sealed` the iv, ciphertext and tag, both base64url. Only the data plane
 * opens it; claw-auth passes it on unread and keeps the reference the data plane answers with.
 */
export const SealedTask = z.strictObject({
  keyId: z.string().min(1).max(256),
  epk: z.string().min(1).max(256),
  sealed: z.string().min(1).max(MAX_SEALED_TASK_CHARS),
});
export type SealedTask = z.infer<typeof SealedTask>;

/**
 * What the browser says about a sealed task so the decisions made before the run starts stay the
 * same (xyne-claw-shared task-command-names.ts `taskHint`): its leading command's name, whether
 * it is `/compact`, whether it is a turn-control command. It only steers what typing the command
 * would steer, it is never sent to the data plane, and the run's command is the data plane's.
 */
export const TaskHint = z.strictObject({
  command: z.string().regex(/^\/[a-z0-9][a-z0-9_-]{0,31}$/).optional(),
  compact: z.literal(true).optional(),
  control: z.literal(true).optional(),
});
export type TaskHint = z.infer<typeof TaskHint>;

/** Where a reference marker starts in stored text: `⟦ref:r_…⟧`. */
export const MARKER_START = "⟦ref:";
const ONE_MARKER = /^⟦ref:r_[0-9a-f]{24}⟧$/;

/** Whether `text` is one reference marker and nothing else: a stored sealed task or title. */
export function isMarker(text: string | null | undefined): boolean {
  return typeof text === "string" && ONE_MARKER.test(text);
}

/**
 * Why a turn whose task the browser sealed did not start, as the failed turn's `errorCode` names
 * it; the browser answers the first and the last by sending the turn again:
 *   intake-key-changed    the data plane's intake key is no longer the one the task was sealed to
 *   task-seal-refused     the device signature doesn't name this box, this intake key or this title
 *   plain-task-required   the run needs the task's text on the user's own device (a local folder's run)
 */
export const INTAKE_KEY_CHANGED = "intake-key-changed";
export const TASK_SEAL_REFUSED = "task-seal-refused";
export const PLAIN_TASK_REQUIRED = "plain-task-required";
const SEALED_TASK_ERRORS: ReadonlySet<string> = new Set([INTAKE_KEY_CHANGED, TASK_SEAL_REFUSED, PLAIN_TASK_REQUIRED]);

/** `error` when it is one of the sealed-task errors above, exactly. */
export function sealedTaskError(error: unknown): string | undefined {
  return typeof error === "string" && SEALED_TASK_ERRORS.has(error) ? error : undefined;
}

/** What a run's caller is told once the data plane holds its task (start-run.ts `onTaskSealed`). */
export interface SealedTaskRecord {
  /** The marker the data plane keeps the task under (`⟦ref:…⟧`). */
  marker: string;
  /** The run's command: the one claw-auth named, else the `/name` the data plane read from the task. */
  command?: string;
  /** The reference the chat's title will be sealed at, when the turn asked for one. */
  title?: { ref: string; marker: string };
}

/** A chat turn's task as its request carried it. */
export type TurnTask =
  | { ok: true; sealed?: { box: SealedTask; hint: TaskHint }; title?: true }
  | { ok: false; error: string };

/**
 * The new fields of a chat turn's request body (`sealedTask`, `taskHint`, `title`), checked.
 * `plain` is the body's own text field (`message` or `task`), named `plainField` in errors: a
 * sealed turn carries none. A body without the three fields is `{ ok: true }`.
 */
export function turnTaskFromBody(body: Record<string, unknown>, plain: unknown, plainField: string): TurnTask {
  const { sealedTask, taskHint, title } = body;
  if (title !== undefined && title !== true) return { ok: false, error: "title must be true when sent" };
  const asked = title === true ? { title: true as const } : {};
  if (sealedTask === undefined) {
    if (taskHint !== undefined) return { ok: false, error: "taskHint is only sent with sealedTask" };
    return { ok: true, ...asked };
  }
  if (plain !== undefined && plain !== null && plain !== "") return { ok: false, error: `send ${plainField} or sealedTask, not both` };
  const box = SealedTask.safeParse(sealedTask);
  if (!box.success) {
    return { ok: false, error: `sealedTask must be { keyId, epk, sealed }: three strings, sealed at most ${MAX_SEALED_TASK_CHARS} characters` };
  }
  const hint = TaskHint.safeParse(taskHint ?? {});
  if (!hint.success) return { ok: false, error: "taskHint must be { command?, compact?: true, control?: true }" };
  return { ok: true, sealed: { box: box.data, hint: hint.data }, ...asked };
}

/**
 * What the device signature names besides the conversation: the user's text exactly as sent (a
 * chat turn; the run starts with it unchanged), or the Spaces message the run answers (a thread
 * or DM message; the data plane builds the instruction from it), with `card` when the run is a
 * click on that message's card (the data plane builds the instruction from the click), and
 * `spacesAgent`: Spaces' signed word for which agent the message went to (its claw/events.ts
 * mintRunAgentToken), which the data plane checks the run's agent against. A chat turn's text
 * can also come as `sealedTask`, the box the browser sealed it in: the signature then names the
 * box and the intake key, and the run starts with what the data plane opens. `title`: the
 * browser asked for (and signed for) a chat title made from the task; sent on as it came.
 */
export const RunSigned = z.union([
  z.object({ task: z.string(), title: z.literal(true).optional() }),
  z.object({ sealedTask: SealedTask, title: z.literal(true).optional() }),
  z.object({ message: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/), card: CardClick.optional(), spacesAgent: z.string().min(1).max(8192).optional() }),
]);
export type RunSigned = z.infer<typeof RunSigned>;

/** What the user's browser sent with a chat turn (the chat routes pass it to the run). */
export const BrowserRun = z.object({ transitKey: TransitKey.optional(), deviceSignature: DeviceSignature.optional(), client: RunClient.optional(), signed: RunSigned.optional() });
export type BrowserRun = z.infer<typeof BrowserRun>;

/** The browser's key from `x-claw-transit-key`. */
export function transitKeyFromRequest(req: Request): TransitKey | undefined {
  return TransitKeyHeader.safeParse(req.headers[TRANSIT_KEY_HEADER]).data;
}

/** The request's address (behind the trusted proxies) and user agent; undefined when unparseable. */
export function runClientFromRequest(req: Request): RunClient | undefined {
  const userAgent = req.headers["user-agent"]?.slice(0, 512);
  return RunClient.safeParse({ ip: req.ip, ...(userAgent ? { userAgent } : {}) }).data;
}

function deviceSignatureFromRequest(req: Request): string | undefined {
  return DeviceSignatureHeader.safeParse(req.headers[DEVICE_SIGNATURE_HEADER]).data;
}

/**
 * The browser's key and signature for a chat turn. `transit: false` when the reply is read
 * somewhere else (a channel), which needs plain text.
 */
export function browserRunFromRequest(req: Request, { transit = true }: { transit?: boolean } = {}): BrowserRun {
  return {
    ...(transit ? { transitKey: transitKeyFromRequest(req) } : {}),
    deviceSignature: deviceSignatureFromRequest(req),
    client: runClientFromRequest(req),
  };
}
