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
import { chatCommand } from "xyne-claw-shared/task-command-names";
import { ANSWER_NOT_KEPT, ANSWER_NOT_SEALED, FILES_ONLY_ANSWER } from "xyne-claw-shared/text-refs";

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

/**
 * A chat turn's text as the browser sealed it to the data plane's intake key (GET
 * /agent-chat/:slug/task-intake): only the data plane opens it. claw-auth passes it on unread and
 * stores the marker the data plane answers with in place of the text.
 */
export const SealedTask = z.strictObject({
  keyId: z.string().min(1),
  epk: z.string().min(1),
  sealed: z.string().min(1).max(262144),
});
export type SealedTask = z.infer<typeof SealedTask>;

/** Whether `s` is one reference marker and nothing else (`⟦ref:r_<24 hex>⟧`). */
export function isSealedText(s: unknown): boolean {
  return typeof s === "string" && /^⟦ref:r_[0-9a-f]{24}⟧$/.test(s);
}

/**
 * Why a sealed turn did not start, as its failed frame's `errorCode`:
 *   intake-key-changed   the data plane's intake key is no longer the one the text was sealed to
 *   task-seal-refused    the device signature doesn't name this box or this intake key
 *   plain-task-required  the run needs the text on the user's own device (a local folder's run)
 */
export const INTAKE_KEY_CHANGED = "intake-key-changed";
export const TASK_SEAL_REFUSED = "task-seal-refused";
export const PLAIN_TASK_REQUIRED = "plain-task-required";

const SEALED_TURN_MESSAGES: Record<string, string> = {
  [INTAKE_KEY_CHANGED]: "The encryption key changed before your message was sent. Please send it again.",
  [TASK_SEAL_REFUSED]: "Your encrypted message could not be verified. Refresh this page and send it again.",
  [PLAIN_TASK_REQUIRED]: "This chat runs on your own device, which was not ready when your message was sent. Please send it again.",
};

/**
 * The texts claw-auth itself writes as a chat turn's answer: fixed notices, so a stored answer
 * never holds an error string, a name or anything the model wrote. The sealed-turn notices are above.
 */
export const PLATFORM_TEXT = Object.freeze({
  sessionLocked: "Still finishing your previous answer - try again in a few seconds.",
  // For a run's internal `session_locked` error, which is not an answer. Keep in sync with the dashboard's askAIErrorMapping.ts.
  sessionBusy: "This conversation is still processing your previous message. Please wait a moment, then send it again.",
  startFailed: "Could not start this run. Please try again.",
  agentStartFailed: "Failed to start agent",
  stoppedUnexpectedly: "This run stopped unexpectedly.",
  noResponse: "No response",
  timedOut: "Agent timed out",
  branchFailed: "Failed to create branch session",
  localFolderUnavailable: "This conversation is attached to a local folder, which needs the Xyne desktop app with a paired Codex or Claude CLI online.",
  localHarnessUnreachable: "I couldn't reach your local harness on your machine, and running this on Xyne's servers instead didn't start either. Open the Xyne desktop app (or turn off the local harness for this agent) and try again.",
  emptyAnswer: "The model returned nothing for this turn. Check the run's debug view for why.",
  agentDraftDeliveryFailed: "I drafted the agent but couldn't post it for approval. Please try again.",
  agentDraftLeadIn: "I've drafted an agent for this — have a look and approve it below if it's right.",
  requestCancelled: "The request was cancelled.",
  interrupted: "The assistant was interrupted before it could finish responding. Please try again.",
  noDoneFrame: "Claw SSE stream ended without a done frame",
  delegationFailed: "Delegation failed.",
  delegationCancelled: "Delegation cancelled.",
  runFailed: "This run failed. Please try again.",
  briefTask: "Generate my daily brief for today.",
  // The runtime's own answers in place of a text it couldn't seal or open.
  answerNotKept: ANSWER_NOT_KEPT,
  answerNotSealed: ANSWER_NOT_SEALED,
  filesOnly: FILES_ONLY_ANSWER,
  /** The result a sweep gives a tool call whose end event never came (repositories/agentRunRepository.ts finalize). */
  toolEndDropped: "(no result — tool end event was not received)",
});

/** The openers of the agent-card turns' texts, which quote a slug, a name or a description the model chose. */
export const AGENT_CARD_TEXT_OPENERS = ["**🤖 Drafted an agent — ", "I drafted an agent but `", "An agent called **"] as const;

/** Agent cards hold only agents' names, descriptions and slugs (a draft no prompt), so they stay plain (and can be
 *  repainted, lib/agent-card-render.ts retireSupersededAgentCards). */
export const isAgentCardFlow = (screenId: unknown): boolean =>
  typeof screenId === "string" && (screenId.startsWith("agent-card-") || screenId.startsWith("agent-summary-"));

type AgentCardNode = { props?: { variant?: unknown; agent?: Record<string, unknown> } };
const draftAgentOf = (node: unknown) => {
  const props = (node as AgentCardNode | null)?.props;
  return props?.variant === "draft" ? props.agent : undefined;
};
const cardNodes = (flow: unknown): unknown[] => {
  const nodes = (flow as { components?: unknown } | null)?.components;
  return Array.isArray(nodes) ? nodes : [];
};

/** Whether an agent card's draft carries its prompt; the browser asks for that by request id instead. */
export const holdsDraftPrompt = (flow: unknown): boolean => cardNodes(flow).some((n) => !!draftAgentOf(n)?.["systemPrompt"]);

/** `flow` with no prompt on its draft; any other card as it is. */
export function withoutDraftPrompt<T>(flow: T): T {
  if (!holdsDraftPrompt(flow)) return flow;
  const components = cardNodes(flow).map((n) => {
    const agent = draftAgentOf(n);
    if (!agent) return n;
    const { systemPrompt: _, ...rest } = agent;
    return { ...(n as object), props: { ...(n as AgentCardNode).props, agent: rest } };
  });
  return { ...flow, components };
}

const CARD_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The two ids a sealed card keeps plain beside it: Spaces mints the card's action token from them (apps/backend flowToken.ts). */
export function flowTokenIds(flow: unknown): { spacesAppId: string; chatMessageId: string } | undefined {
  const { spacesAppId, chatMessageId } = (flow as { data?: Record<string, unknown> } | null)?.data ?? {};
  const id = (v: unknown): v is string => typeof v === "string" && CARD_ID.test(v);
  return id(spacesAppId) && id(chatMessageId) ? { spacesAppId, chatMessageId } : undefined;
}

/** Whether a stored text is one claw-auth wrote itself: a platform notice, a sealed-turn notice or an agent-card turn. */
export const isPlatformText = (s: string): boolean =>
  (Object.values(PLATFORM_TEXT) as string[]).includes(s) || Object.values(SEALED_TURN_MESSAGES).includes(s) || AGENT_CARD_TEXT_OPENERS.some((o) => s.startsWith(o));

/** What the user reads for one of the codes above; undefined for any other error. */
export function sealedTurnMessage(error: unknown): string | undefined {
  return typeof error === "string" ? SEALED_TURN_MESSAGES[error] : undefined;
}

/** The answer to a turn sent as text that this browser should have sealed: an out-of-date page. */
export const REFRESH_REQUIRED = "refresh-required: This page is out of date. Refresh it, then send your message again.";

/**
 * A chat turn's `sealedTask`, checked. `plain` is the body's text field, named `field` in errors:
 * a sealed turn carries none. A body without `sealedTask` is `{ ok: true }`. `command` is the
 * sealed text's command, which the browser sends in the open and signs: all claw-auth knows of
 * the text.
 */
export function sealedTaskFromBody(
  body: Record<string, unknown>,
  plain: unknown,
  field: string,
): { ok: true; sealedTask?: SealedTask; command?: string } | { ok: false; error: string } {
  if (body["sealedTask"] === undefined) return { ok: true };
  if (plain !== undefined && plain !== null && plain !== "") return { ok: false, error: `send ${field} or sealedTask, not both` };
  const parsed = SealedTask.safeParse(body["sealedTask"]);
  if (!parsed.success) return { ok: false, error: "sealedTask must be { keyId, epk, sealed }: three non-empty strings, sealed at most 262144 characters" };
  const command = body["command"];
  if (command === undefined) return { ok: true, sealedTask: parsed.data };
  // A page loaded before /dashboard was removed still names it; the runtime runs it as an ordinary task.
  if (typeof command !== "string" || (command !== "/dashboard" && chatCommand(command) !== command)) return { ok: false, error: "command must be one chat command, such as /design" };
  return { ok: true, sealedTask: parsed.data, command };
}

/**
 * What the device signature names besides the conversation: the user's text exactly as sent (a
 * chat turn; the run starts with it unchanged), or the box the browser sealed that text in
 * (`sealedTask`; the signature names the box and the intake key), or the Spaces message the run
 * answers (a thread or DM message; the data plane builds the instruction from it), with `card`
 * when the run is a click on that message's card (the data plane builds the instruction from
 * the click), and `spacesAgent`: Spaces' signed word for which agent the message went to (its
 * claw/events.ts mintRunAgentToken), which the data plane checks the run's agent against.
 */
export const RunSigned = z.union([
  z.object({ task: z.string() }),
  z.object({ sealedTask: SealedTask, command: z.string().optional() }),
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
