/**
 * A person's brain card (brain-ingest-flow.md §7): one card per person, in their DM with the Brain
 * agent (`brain-builder`), saying how many calls and files wait for their brain, with **Build all**.
 *
 * The Spaces backend asks for it (POST /internal/brain-card, a Spaces service assertion) each time
 * the person's pending items change. The card is posted once, as the agent's bot, and updated in
 * place after that; the message is remembered per person in Redis (no expiry). With nothing
 * waiting it reads "Your brain is up to date" and has no button.
 *
 * The click (routes/flow-action.ts `brain-build`) starts the brain-builder run as the clicking
 * person. The card's data carries an HMAC (the same action signing key as the other cards) over
 * the owner, workspace, DM channel and the card's conversation; only the owner may click it.
 */
import { BRAIN_RETRY_ACTION_ID, BRAIN_STOP_ACTION_ID, buildBrainBuildFlow, type BrainCardState, type FlowDefinition } from "xyne-claw-shared";
import { BRAIN_BUILDER_AGENT_SLUG } from "xyne-claw-shared/brain-builder";
import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { internalFetch } from "./safe-fetch.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import { SpacesApiError } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { spacesAppFetch, spacesBot } from "../surfaces/spaces/client.js";
import { getAgentBotAuth, type AgentBotAuth, type BotRef } from "./spaces-bot.js";
import type { ApprovedRun } from "./data-plane.js";
import { readNote, signNote } from "./session-note.js";

const log = createLogger("brain-card");

export const BRAIN_BUILD_ACTION_TYPE = "brain-build";
export const BRAIN_BUILD_ACTION_ID = "brain-build-run";

/** What a card's HMAC binds. */
export interface BrainCardBinding {
  ownerUserId: string;
  workspaceId: string;
  channelId: string;
  conversationId: string;
}

/** The signed action payload of a brain card (signed at post, verified at click). */
export function brainBuildActionPayload(b: BrainCardBinding): Record<string, unknown> {
  return {
    actionType: BRAIN_BUILD_ACTION_TYPE,
    ownerUserId: b.ownerUserId,
    workspaceId: b.workspaceId,
    channelId: b.channelId,
    conversationId: b.conversationId,
  };
}

/** The remembered card of one person: its message, and the time of the status it shows. */
interface BrainCardRecord {
  messageId: string;
  channelId: string;
  conversationId: string;
  countedAt?: number;
  /** What the card last showed, as Spaces sent it: claw-auth redraws it when a build starts or ends between batches. */
  lastState?: BrainCardState;
}

const cardKey = (workspaceId: string, spacesUserId: string) => `sealed:brain-card:${workspaceId}:${spacesUserId}`;
/** What the card last showed, apart from where the card is: it can name files, so it is not kept for good. */
const cardStateKey = (workspaceId: string, spacesUserId: string) => `sealed:brain-card-state:${workspaceId}:${spacesUserId}`;
const CARD_STATE_TTL_SEC = 30 * 24 * 60 * 60;
const lockKey = (workspaceId: string, spacesUserId: string) => `brain-card-lock:${workspaceId}:${spacesUserId}`;
const LOCK_TTL_SEC = 30;
const LOCK_WAIT_MS = 8_000;
const LOCK_POLL_MS = 250;

export class BrainCardBusyError extends Error {
  constructor() {
    super("The brain card is being updated; try again.");
    this.name = "BrainCardBusyError";
  }
}

/** One card change at a time per person: the first post must not race a second one. */
async function withCardLock<T>(workspaceId: string, spacesUserId: string, fn: () => Promise<T>): Promise<T> {
  const redis = redisService.getConnection();
  const key = lockKey(workspaceId, spacesUserId);
  const token = `${process.pid}:${Date.now()}:${Math.random()}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  while ((await redis.set(key, token, "EX", LOCK_TTL_SEC, "NX")) !== "OK") {
    if (Date.now() >= deadline) throw new BrainCardBusyError();
    await new Promise((r) => setTimeout(r, LOCK_POLL_MS));
  }
  try {
    return await fn();
  } finally {
    if ((await redis.get(key).catch(() => null)) === token) await redis.del(key).catch(() => 0);
  }
}

async function readCard(workspaceId: string, spacesUserId: string): Promise<BrainCardRecord | null> {
  const redis = redisService.getConnection();
  const keys = [cardKey(workspaceId, spacesUserId), cardStateKey(workspaceId, spacesUserId)] as const;
  const [raw, stateRaw] = await Promise.all([redis.get(keys[0]), redis.get(keys[1])]);
  const r = readNote<Partial<BrainCardRecord>>(keys[0], raw);
  if (!r) return null;
  const state = readNote<BrainCardState>(keys[1], stateRaw);
  return r.messageId && r.channelId && r.conversationId
      ? {
          messageId: r.messageId,
          channelId: r.channelId,
          conversationId: r.conversationId,
          ...(typeof r.countedAt === "number" ? { countedAt: r.countedAt } : {}),
          ...(state ? { lastState: state } : {}),
        }
      : null;
}

async function saveCard(workspaceId: string, spacesUserId: string, card: BrainCardRecord): Promise<void> {
  const { lastState, ...place } = card;
  const redis = redisService.getConnection();
  await redis.set(cardKey(workspaceId, spacesUserId), signNote(cardKey(workspaceId, spacesUserId), place));
  if (lastState) await redis.set(cardStateKey(workspaceId, spacesUserId), signNote(cardStateKey(workspaceId, spacesUserId), lastState), "EX", CARD_STATE_TTL_SEC);
}

/** The Brain agent added to `workspaceId`, with its install there; null when it isn't added. */
export async function findBrainAgentInWorkspace(workspaceId: string): Promise<{
  agent: { id: string; slug: string; orgId: string; name: string; spacesAppId: string | null; config: unknown };
} | null> {
  const row = await prisma.agentSpacesInstall.findFirst({
    where: { workspaceId, agent: { slug: BRAIN_BUILDER_AGENT_SLUG, enabled: true } },
    select: { agent: { select: { id: true, slug: true, orgId: true, name: true, spacesAppId: true, config: true } } },
  });
  return row ? { agent: row.agent } : null;
}

async function signedFlow(binding: BrainCardBinding, state: BrainCardState): Promise<FlowDefinition> {
  const { signAction } = await import("../routes/mcp.js");
  return buildBrainBuildFlow({ ...state, signed: { ...binding, signature: signAction(brainBuildActionPayload(binding)) } });
}

/** Replace the card's flow; "gone" when Spaces no longer has the message. */
async function updateCard(bot: BotRef, auth: AgentBotAuth, card: BrainCardRecord, flowJSON: FlowDefinition): Promise<"ok" | "gone"> {
  try {
    await spacesBot(
      "chat/updateMessage",
      { body: { messageId: card.messageId, flowJSON, userId: auth.botUserId, channelId: card.channelId } },
      bot,
    );
    return "ok";
  } catch (err) {
    if (err instanceof SpacesApiError && (err.status === 404 || err.status === 410)) return "gone";
    throw err;
  }
}

export type BrainCardResult =
  | { status: "posted" | "updated"; messageId: string }
  | { status: "no-agent" | "stale" | "nothing-waiting" };

/**
 * Post or update `spacesUserId`'s brain card in `workspaceId` with this state. `countedAt` (when
 * the backend read it) keeps a late, older update from overwriting a newer one.
 */
export async function upsertBrainCard(
  input: BrainCardState & {
    spacesUserId: string;
    workspaceId: string;
    countedAt?: number | undefined;
  },
): Promise<BrainCardResult> {
  const { spacesUserId, workspaceId, countedAt, ...rest } = input;
  const state: BrainCardState = {
    ...rest,
    calls: Math.max(0, Math.floor(input.calls)),
    files: Math.max(0, Math.floor(input.files)),
  };
  return drawBrainCard({ spacesUserId, workspaceId, countedAt }, () => state);
}

/**
 * Draw the person's card. `stateOf` gets the remembered card once the card's lock is held, so a redraw
 * from the saved state never puts an older state over one drawn meanwhile; null draws nothing.
 */
async function drawBrainCard(
  who: { spacesUserId: string; workspaceId: string; countedAt?: number | undefined },
  stateOf: (card: BrainCardRecord | null) => BrainCardState | null,
): Promise<BrainCardResult> {
  const { spacesUserId, workspaceId, countedAt } = who;
  const found = await findBrainAgentInWorkspace(workspaceId);
  if (!found) return { status: "no-agent" };
  const bot: BotRef = { clawAgentId: found.agent.id, workspaceId };
  const auth = await getAgentBotAuth(bot.clawAgentId, workspaceId);
  if (!auth) return { status: "no-agent" };

  return withCardLock(workspaceId, spacesUserId, async () => {
    let card = await readCard(workspaceId, spacesUserId);
    if (card?.countedAt !== undefined && countedAt !== undefined && countedAt < card.countedAt) {
      return { status: "stale" } as const;
    }
    const at = countedAt !== undefined ? { countedAt } : {};
    const state = stateOf(card);
    if (!state) return { status: "nothing-waiting" } as const;

    if (card) {
      const shown = await withBuildUnderWay(card.conversationId, state);
      const flow = await signedFlow({ ownerUserId: spacesUserId, workspaceId, channelId: card.channelId, conversationId: card.conversationId }, shown);
      if ((await updateCard(bot, auth, card, flow)) === "ok") {
        await saveCard(workspaceId, spacesUserId, { ...card, ...at, lastState: state });
        return { status: "updated", messageId: card.messageId } as const;
      }
      log.info(`[brain-card] card ${card.messageId} is gone; posting a new one`);
      card = null;
    }
    // A first card only when there is something to show: items waiting, or a build running.
    const somethingToShow = state.calls + state.files > 0 || (state.building?.length ?? 0) > 0;
    if (!somethingToShow) return { status: "nothing-waiting" } as const;

    // First card: open the DM, post the status without a button, then sign the card for the
    // conversation Spaces gave it and add **Build all**.
    const dm = (await spacesAppFetch("/channel/openDm", { targetUserId: spacesUserId, workspaceId }, bot)) as { channelId?: string };
    if (!dm?.channelId) throw new Error("Spaces opened no DM with the person");
    const posted = await spacesBot(
      "chat/postMessage",
      { body: { channelId: dm.channelId, flow: buildBrainBuildFlow(state), userId: auth.botUserId, workspaceId } },
      bot,
    );
    if (!posted.messageId || !posted.conversationId) throw new Error("Spaces posted the brain card without a message or conversation id");
    const newCard: BrainCardRecord = {
      messageId: posted.messageId,
      channelId: posted.channelId ?? dm.channelId,
      conversationId: posted.conversationId,
      ...at,
      lastState: state,
    };
    await saveCard(workspaceId, spacesUserId, newCard);
    const flow = await signedFlow({ ownerUserId: spacesUserId, workspaceId, channelId: newCard.channelId, conversationId: newCard.conversationId }, state);
    try {
      await updateCard(bot, auth, newCard, flow);
    } catch (err) {
      // The card shows the status without a button until the next change updates it.
      log.warn(`[brain-card] could not add Build all to card ${newCard.messageId}: ${errMsg(err)}`);
    }
    return { status: "posted", messageId: newCard.messageId } as const;
  });
}

/**
 * The state to draw: a build run still under way in the card's conversation (between two batches,
 * or wrapping up after its batch) shows as building, with Stop, never as Build all.
 */
async function withBuildUnderWay(conversationId: string, state: BrainCardState): Promise<BrainCardState> {
  if ((state.building?.length ?? 0) > 0) return state;
  const key = currentBuildKey(conversationId);
  const underWay = readNote<CurrentBuildRun>(key, await redisService.getConnection().get(key).catch(() => null));
  return { ...state, continuing: underWay !== null };
}

/**
 * Redraw the person's card from what it last showed (no new counts from Spaces): a build run of
 * theirs started or ended, which changes whether the card shows Stop or its button. Never throws.
 */
export async function redrawBrainCard(workspaceId: string, spacesUserId: string): Promise<void> {
  try {
    await drawBrainCard({ spacesUserId, workspaceId }, (card) => card?.lastState ?? null);
  } catch (err) {
    log.warn(`[brain-card] could not redraw the card: ${errMsg(err)}`);
  }
}

export type BrainBuildClick =
  | { ok: true; binding: BrainCardBinding }
  | { ok: false; status: number; message: string };

/**
 * Checks a click on a brain card before anything runs: the card's fields and HMAC, the click's
 * workspace (the agent route's event token) and that the clicker is the brain's owner.
 */
export async function checkBrainBuildClick(
  data: Record<string, unknown>,
  click: { actionId: string; rawCallerUserId: string | null | undefined; workspaceId: string | undefined },
): Promise<BrainBuildClick> {
  if (![BRAIN_BUILD_ACTION_ID, BRAIN_STOP_ACTION_ID, BRAIN_RETRY_ACTION_ID].includes(click.actionId)) {
    return { ok: false, status: 400, message: "Unknown brain-build action" };
  }
  const str = (k: string) => (typeof data[k] === "string" && data[k] ? (data[k] as string) : undefined);
  const ownerUserId = str("ownerUserId");
  const workspaceId = str("workspaceId");
  const channelId = str("channelId");
  const conversationId = str("conversationId");
  const signature = str("signature");
  if (!ownerUserId || !workspaceId || !channelId || !conversationId || !signature) {
    return { ok: false, status: 400, message: "This card is not ready yet; try again in a moment." };
  }
  const binding = { ownerUserId, workspaceId, channelId, conversationId };
  const { verifyActionSignature } = await import("../routes/mcp.js");
  if (!verifyActionSignature(brainBuildActionPayload(binding), signature)) {
    log.error("[brain-card] brain-build HMAC verification failed");
    return { ok: false, status: 422, message: "Brain card verification failed" };
  }
  // Only on the agent route: Spaces' event token names the click's workspace.
  if (!click.workspaceId || click.workspaceId !== workspaceId) {
    return { ok: false, status: 403, message: "Unauthorized" };
  }
  if (!click.rawCallerUserId || click.rawCallerUserId !== ownerUserId) {
    log.warn(`[brain-card] brain-build refused: the clicker is not the brain's owner`);
    return { ok: false, status: 403, message: "Only the owner of this brain can build it." };
  }
  return { ok: true, binding };
}

/** Whether the brain card route is on (ENABLE_BRAIN_INGEST). */
export function brainCardEnabled(): boolean {
  return CONFIG.brainIngestEnabled;
}

// ─── The end of a build run (R17), and the next batch ─────────────────────

/**
 * The build run a Brain conversation is running now: whose brain it builds, and what starts the
 * next batch (the click's dispatch payload and session context, no secrets: the Claw user token is
 * kept apart, per run, by spaces-request-auth.ts).
 */
export interface CurrentBuildRun {
  sessionId: string;
  spacesUserId: string;
  workspaceId: string;
  /** The clicking person's claw-auth user id (runs are started for them). */
  clawUserId: string;
  /** 1 for the click's own run, then 2, 3 … for the batches that follow it. */
  batch: number;
  /** When this run was started (ms): Spaces stops only a batch claimed after it. */
  startedAt: number;
  /**
   * The Build all click's approved run, kept when it started: every batch continues it, so a run the
   * person approves meanwhile in the same DM (a chat with the Brain agent) can't take its place.
   */
  approvedRun?: ApprovedRun;
  dispatchPayload: Record<string, unknown>;
  sessionContext: Record<string, unknown>;
}

const currentBuildKey = (conversationId: string) => `sealed:brain-build-run:${conversationId}`;
/** Longer than any build run lives (its Claw user token lasts 6 h). */
const CURRENT_BUILD_TTL_SECONDS = 24 * 60 * 60;
/**
 * The most batches one Build all click may build, the click's own run included: the data plane's highest
 * (plane/loops.rs MAX_TURNS). A click that signs for no number gets its default, 5 (DEFAULT_TURNS); the
 * card then offers the rest.
 */
export const MAX_BUILD_BATCHES = 50;

/** Removes the record if it is still the one just read: of two that read it, one takes it. */
const TAKE_IF_SAME = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;
/** Replaces the record if it is still the one just read. */
const REPLACE_IF_SAME = `if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[3]) return 1 end return 0`;
/** Its approved run may be added (keepBrainBuildApproval) between the read and the take: read again. */
const TAKE_TRIES = 3;

/** Read and remove the conversation's build run record if it is one of `sessionIds`' (one caller gets it), else null. */
async function takeCurrentBuildRun(conversationId: string, sessionIds: string[]): Promise<CurrentBuildRun | null> {
  const redis = redisService.getConnection();
  const key = currentBuildKey(conversationId);
  for (let i = 0; i < TAKE_TRIES; i++) {
    const raw = await redis.get(key);
    const run = readNote<CurrentBuildRun>(key, raw);
    if (!raw || !run || !sessionIds.filter(Boolean).includes(run.sessionId)) return null;
    if ((await redis.eval(TAKE_IF_SAME, 1, key, raw)) === 1) return run;
  }
  return null;
}

/**
 * Keep the approved run of the Build all click that started `sessionId` on its record (data-plane.ts
 * approvedRunIn, read right after the click's run started), if that run is still the current one.
 */
export async function keepBrainBuildApproval(conversationId: string, sessionId: string, clawUserId: string): Promise<void> {
  const { approvedRunIn } = await import("./data-plane.js");
  const approvedRun = await approvedRunIn(clawUserId, conversationId).catch(() => undefined);
  if (!approvedRun) return;
  const redis = redisService.getConnection();
  const key = currentBuildKey(conversationId);
  const raw = await redis.get(key);
  const current = readNote<CurrentBuildRun>(key, raw);
  if (!raw || current?.sessionId !== sessionId) return;
  // Only while it is still there: the run may have ended meanwhile, and its record with it.
  await redis.eval(REPLACE_IF_SAME, 1, key, raw, signNote(key, { ...current, approvedRun }), CURRENT_BUILD_TTL_SECONDS);
}

/** Remember the build run a Build all click (or the batch before it) started, before it starts. */
export async function rememberBrainBuildRun(conversationId: string, run: CurrentBuildRun): Promise<void> {
  await redisService.getConnection().set(currentBuildKey(conversationId), signNote(currentBuildKey(conversationId), run), "EX", CURRENT_BUILD_TTL_SECONDS);
}

/**
 * A Brain run ended, however it ended (its result came back, or its recovery gave up). If it is the
 * conversation's current build run:
 *   1. tell Spaces, which stops the batch the run left unfinished, so the card shows Continue within
 *      seconds instead of after the build lock lapses (R17);
 *   2. if the run completed its batch and more sources wait, start the next batch (below).
 *
 * `sessionIds`: the ended run's session, and its recovery root when a retry ran under a new one. An
 * older run (one /stop ended before a new Build all) does not match and changes nothing. Returns
 * whether a next batch started (it then holds the conversation's slot). Never throws.
 */
export async function brainBuildRunEnded(conversationId: string, sessionIds: string[], ended: { completed: boolean; stoppedByPerson?: boolean }): Promise<boolean> {
  if (!CONFIG.brainIngestEnabled || !conversationId) return false;
  // 1. Only the conversation's current build run, taken in one step: a result and run recovery's
  //    give-up can both report the same end, and only one of them may act on it.
  let current: CurrentBuildRun | null;
  try {
    current = await takeCurrentBuildRun(conversationId, sessionIds);
  } catch (err) {
    log.warn(`[brain-card] could not read the build run that ended: ${errMsg(err)}`);
    return false;
  }
  if (!current) return false;

  let next = false;
  try {
    // 2. Tell Spaces: it stops an unfinished batch, and says what waits.
    const { anyRunStopped } = await import("./brain-run-stops.js");
    const stoppedByPerson = ended.stoppedByPerson === true || (await anyRunStopped(sessionIds)) || (await brainStopRequested(conversationId));
    const report = await reportBuildEnded(current, { runStartedAt: current.startedAt, stoppedByPerson });

    // 3. The next batch: only after a batch that finished with nothing failed, nobody stopped, while
    //    sources wait, within the click's limit. Otherwise the card shows the result (Retry / Continue /
    //    Build all). A stopped run can report `completed` (an interrupt ends it normally).
    if (report) {
      const finishedItsBatch = ended.completed && !stoppedByPerson && report.stopped === false && report.lastBatchFailed === false;
      const more = typeof report.waiting === "number" && report.waiting > 0;
      if (finishedItsBatch && more && current.batch < MAX_BUILD_BATCHES) next = await startNextBrainBatch(conversationId, current);
    }
  } catch (err) {
    log.warn(`[brain-card] could not report the end of a build run: ${errMsg(err)}`);
  }
  // Always, whatever failed above: "starting the next batch" (with Stop) while the next one starts, else
  // its real state. The run's record is gone, so a card left on "Building…" would have a dead Stop.
  await redrawBrainCard(current.workspaceId, current.spacesUserId);
  return next;
}

interface BuildEndedReport {
  stopped?: boolean;
  waiting?: number;
  lastBatchFailed?: boolean;
}

/** Waits before telling Spaces again that a build ended (it may be restarting). */
const REPORT_RETRY_MS = [1_000, 4_000];

/** POST to the Spaces backend as this service: its service assertion signs the body too, which names the person. */
async function postToSpaces(path: string, fields: Record<string, unknown>, extraHeaders: Record<string, string> = {}): Promise<Response> {
  const url = new URL(path, `${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}/`);
  const body = JSON.stringify(fields);
  return internalFetch(
    url.toString(),
    {
      method: "POST",
      headers: { ...extraHeaders, "Content-Type": "application/json", ...serviceAuthHeaders("xyne-spaces", "POST", url.pathname, body) },
      body,
    },
    { timeoutMs: 20_000 },
  );
}

/** Tell Spaces the person's build run ended, trying again while it is unreachable. Null when it never took it. */
async function reportBuildEnded(
  who: { spacesUserId: string; workspaceId: string },
  ended: { runStartedAt?: number; stoppedByPerson: boolean },
): Promise<BuildEndedReport | null> {
  const body = {
    userId: who.spacesUserId,
    workspaceId: who.workspaceId,
    ...(ended.runStartedAt !== undefined ? { runStartedAt: ended.runStartedAt } : {}),
    ...(ended.stoppedByPerson ? { stoppedByPerson: true } : {}),
  };
  for (let attempt = 0; ; attempt++) {
    let failure: string;
    try {
      const res = await postToSpaces("/api/internal/claw/brain-build-ended", body);
      if (res.ok) return (await res.json()) as BuildEndedReport;
      failure = `HTTP ${res.status}`;
      // Refused, not unreachable: the same call would be refused again.
      if (res.status < 500) attempt = REPORT_RETRY_MS.length;
    } catch (err) {
      failure = errMsg(err);
    }
    log.warn(`[brain-card] build-ended not accepted by Spaces: ${failure}`);
    const wait = REPORT_RETRY_MS[attempt];
    if (wait === undefined) return null;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

// ─── Stop ─────────────────────────────────────────────────────────────────

/**
 * Stop was clicked in this conversation since its last Build all. A build has moments with no run to
 * cancel (its first run, or the next batch, is just starting): whoever is starting one checks this
 * before and after, so a Stop that lands there isn't lost.
 */
const stopRequestKey = (conversationId: string) => `brain-card:stop-requested:${conversationId}`;
const STOP_REQUEST_TTL_SECONDS = 60 * 60;

export async function requestBrainStop(conversationId: string): Promise<void> {
  await redisService.getConnection().set(stopRequestKey(conversationId), "1", "EX", STOP_REQUEST_TTL_SECONDS);
}

/** A new Build all: an earlier Stop is not about it. */
export async function clearBrainStopRequest(conversationId: string): Promise<void> {
  await redisService.getConnection().del(stopRequestKey(conversationId));
}

async function brainStopRequested(conversationId: string): Promise<boolean> {
  return !!(await redisService.getConnection().get(stopRequestKey(conversationId)));
}

/** Run `sessionId` is being started: its record is saved, but no run exists yet to cancel. */
const startingKey = (sessionId: string) => `brain-card:build-starting:${sessionId}`;
/** Longer than a start takes; if this process dies meanwhile, Stop works again after it. */
const STARTING_TTL_SECONDS = 120;

export async function markBrainBuildStarting(sessionId: string): Promise<void> {
  await redisService.getConnection().set(startingKey(sessionId), "1", "EX", STARTING_TTL_SECONDS);
}

/**
 * A build run was accepted: Stop can cancel it from now on. If Stop was clicked while it was starting,
 * cancel it now; its end is then reported like any stopped run's. Returns whether it was stopped.
 */
export async function brainBuildStarted(conversationId: string, sessionId: string): Promise<boolean> {
  await redisService.getConnection().del(startingKey(sessionId));
  if (!(await brainStopRequested(conversationId))) return false;
  log.info(`[brain-card] build run ${sessionId} stopped: Stop was clicked while it was starting`);
  const { reconcileStoppedRuns } = await import("../routes/webhook.js");
  const stopped = await reconcileStoppedRuns(conversationId, BRAIN_BUILDER_AGENT_SLUG);
  if (noRunAlive(stopped)) await endDeadBrainBuild(conversationId);
  return true;
}

/** After a Stop: no run was alive to cancel (not a cancel that failed: that run may still be going). */
export function noRunAlive(stop: { stopped: number; cleaned: number; hadRunningRows: boolean }): boolean {
  return stop.stopped === 0 && (stop.cleaned > 0 || !stop.hadRunningRows);
}

/**
 * Stop was clicked and no run is alive: nothing else will report the build's end.
 *   "starting"  its run is just being started: whoever starts it sees the Stop (brainBuildStarted)
 *   "ended"     its run died (Claw restarted during it, say): the build on record is ended here
 *   "none"      no build on record. With `owner`, Spaces is told anyway: it stops a batch left behind
 *               and sends the card's real state, so a card still showing Stop puts itself right.
 */
export async function endDeadBrainBuild(
  conversationId: string,
  owner?: { spacesUserId: string; workspaceId: string },
): Promise<"starting" | "ended" | "none"> {
  const redis = redisService.getConnection();
  const key = currentBuildKey(conversationId);
  const current = readNote<CurrentBuildRun>(key, await redis.get(key).catch(() => null));
  if (!current) {
    if (owner) {
      await reportBuildEnded(owner, { stoppedByPerson: true });
      await redrawBrainCard(owner.workspaceId, owner.spacesUserId);
    }
    return "none";
  }
  const { sessionId } = current;
  if (await redis.get(startingKey(sessionId)).catch(() => null)) return "starting";
  await brainBuildRunEnded(conversationId, [sessionId], { completed: false, stoppedByPerson: true });
  return "ended";
}

/** "Try again" on the sources given up on: they wait for the next Build all, with all their tries back. Spaces acts for the person `clawUserToken` (the click's) names. */
export async function retryGivenUpSources(owner: { spacesUserId: string; workspaceId: string }, clawUserToken: string): Promise<number> {
  const { CLAW_USER_TOKEN_HEADER } = await import("./spaces-request-auth.js");
  const res = await postToSpaces(
    "/api/internal/claw/brain-retry-given-up",
    { userId: owner.spacesUserId, workspaceId: owner.workspaceId },
    { [CLAW_USER_TOKEN_HEADER]: clawUserToken },
  );
  if (!res.ok) throw new Error(`Spaces answered HTTP ${res.status}`);
  return ((await res.json()) as { retried?: number }).retried ?? 0;
}

/** A Build all click's run did not start: drop its record, so the card shows Build all again, not "Building…". */
export async function forgetUnstartedBrainBuild(conversationId: string, sessionId: string): Promise<void> {
  await redisService.getConnection().del(startingKey(sessionId)).catch(() => 0);
  const dropped = await takeCurrentBuildRun(conversationId, [sessionId]).catch(() => null);
  if (dropped) await redrawBrainCard(dropped.workspaceId, dropped.spacesUserId);
}

/**
 * Start the next batch of a brain build, in a session of its own (no chat history: what earlier
 * batches did is in the brain). It continues the run the person approved with their Build all
 * click: the data plane writes its task ("brain-next-batch", turns.rs) and allows it only on a
 * loop that began with a Build all click, in the same conversation, within 6 hours, and counts
 * the batches itself (plane/loops.rs: at most the turns the click's signature allows). It acts as
 * the person with the click's Claw user token (also 6 hours). False when it can't start: the card
 * then offers Build all for what still waits.
 */
async function startNextBrainBatch(conversationId: string, current: CurrentBuildRun): Promise<boolean> {
  // 0. Stop, clicked since the last batch ended: there was no run then to cancel.
  if (await brainStopRequested(conversationId)) return false;

  // 1. The click's token, for the new run's Spaces calls.
  const { rememberRunClawUserToken, runClawUserToken } = await import("./spaces-request-auth.js");
  const token = await runClawUserToken(current.sessionId, current.spacesUserId, current.workspaceId);
  if (!token) {
    log.info(`[brain-card] next batch not started: the click's Claw user token has expired`);
    return false;
  }

  // 2. The new run: its own id, session and token, remembered as the conversation's build run first.
  const sessionId = randomUUID();
  const batch = current.batch + 1;
  const eventId = `brain-build_${sessionId}`;
  const task = `Build my brain (batch ${batch})`;
  const dispatchPayload = {
    ...current.dispatchPayload,
    sessionId,
    task,
    piSessionConversationId: `${conversationId}__build__${sessionId}`,
    traceId: eventId,
    idempotencyKey: eventId,
  };
  const sessionContext = { ...current.sessionContext, task, traceId: eventId };
  await rememberRunClawUserToken(sessionId, token);
  await markBrainBuildStarting(sessionId);
  await rememberBrainBuildRun(conversationId, { ...current, sessionId, batch, startedAt: Date.now(), dispatchPayload, sessionContext });

  // 3. Start it as a continuation of the click's run (the data plane words its task). Its session
  //    context is stored first: its first tool call is checked against it (a Brain agent run). Its text has a marker only once the run
  //    has started, so it is stored with that in step 4.
  const { setSession } = await import("../routes/webhook.js");
  const { runFor } = await import("./run-control.js");
  const start = async () => {
    await setSession(sessionId, { ...sessionContext, task: "" } as unknown as Parameters<typeof setSession>[1]);
    return runFor(dispatchPayload, {
      userId: current.clawUserId,
      goalTurn: { turn: "brain-next-batch", maxTurns: MAX_BUILD_BATCHES },
      ...(current.approvedRun ? { continuesRun: current.approvedRun } : {}),
    });
  };
  const run = await start().catch((err: unknown) => ({ ok: false as const, error: errMsg(err), status: 0, sessionId }));
  if (!run.ok) {
    log.warn(`[brain-card] next batch did not start: ${run.error || `HTTP ${run.status}`}`);
    await redisService.getConnection().del(startingKey(sessionId));
    await takeCurrentBuildRun(conversationId, [sessionId]);
    return false;
  }

  // 4. Its replies and its end come back like the first run's.
  //    The run goes on without this: what was stored before it started is enough to deliver them.
  await setSession(run.sessionId, sessionContext as unknown as Parameters<typeof setSession>[1]).catch((err) =>
    log.warn(`[brain-card] next batch's session not stored with its text: ${errMsg(err)}`),
  );

  // 5. A batch that goes silent (no result ever comes) is caught by the recovery watchdog, which
  //    ends it (run-recovery-worker.ts markExhausted → brainBuildRunEnded): the card shows Continue.
  //    No retries: a continuation can only start as the data plane's next turn, not be re-sent.
  const { registerRunRecovery } = await import("../queue/run-recovery-worker.js");
  await registerRunRecovery({
    rootSessionId: run.sessionId,
    maxRetries: 0,
    timeoutMs: CONFIG.runRecoveryTimeoutMs,
    retryBackoffMs: CONFIG.runRecoveryBackoffMs,
    dispatchPayload: dispatchPayload as unknown as Parameters<typeof registerRunRecovery>[0]["dispatchPayload"],
    sessionContext: sessionContext as unknown as Parameters<typeof registerRunRecovery>[0]["sessionContext"],
  }).catch((err) => log.warn(`[brain-card] next batch's watchdog not registered: ${errMsg(err)}`));

  log.info(`[brain-card] next batch started: batch ${batch}, session ${run.sessionId}`);
  // 6. A Stop clicked while it was starting (it still holds the conversation's slot until it ends).
  await brainBuildStarted(conversationId, sessionId);
  return true;
}
