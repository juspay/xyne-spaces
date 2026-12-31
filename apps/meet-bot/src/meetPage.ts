import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { log } from "./log.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** A meeting participant, as identified by their tile in the Meet page. */
export interface Speaker {
  /** Meet's participant id: stable for the meeting. */
  key: string;
  /** Their name as Meet shows it. */
  name: string;
}

const WATCH_SOURCE = readFileSync(path.join(here, "inpage", "meet-watch.js"), "utf8");
/** The page answers at once or not at all: one that doesn't must not hold the session up. */
const ANSWER_WITHIN_MS = 10_000;
/** What the page may name a speaker; Meet's own names are shorter. */
const MAX_KEY = 256;
const MAX_NAME = 100;

/**
 * Runs in the Meet page before Meet's own code: see inpage/meet-watch.js. `botName` is
 * how Meet names the bot's own account, to know its tile when nothing else on the page tells.
 */
export function watchScript(botName: string): string {
  return `window.__xyneBotName = ${JSON.stringify(botName)};\n${WATCH_SOURCE}`;
}

/** What the meeting UI currently shows; produced by `state()` in inpage/meet-watch.js. */
export interface MeetState {
  inCall: boolean;
  nameInput: boolean;
  blocked: boolean;
  denied: boolean;
  notAdmitted: boolean;
  removed: boolean;
  ended: boolean;
  notFound: boolean;
  /** People in the meeting, the bot included; 0 when the page doesn't say. */
  participants: number;
  /** Meet is showing its "You're the only one here" message. */
  aloneMessage: boolean;
  /** Who Meet currently shows as speaking, once watching has started. */
  speaker: string | null;
  /** Not from the page: why the session can no longer have the meeting transcribed (Relay.lost). */
  mediaLost: EndReason | null;
}

/** Why a session stopped; reported to the backend as-is. */
export type EndReason =
  | "sso_failed"
  | "not_signed_in"
  | "blocked"
  | "denied"
  | "not_admitted"
  | "waiting_room_timeout"
  | "meeting_not_found"
  | "join_button_not_found"
  | "removed"
  | "meeting_ended"
  | "left_call"
  | "alone"
  | "nobody_joined"
  | "max_duration"
  | "relay_disconnected"
  | "page_unresponsive"
  | "bot_busy"
  | "cancelled"
  | "error";

export class MeetError extends Error {
  constructor(readonly reason: EndReason, message?: string) {
    super(message ?? reason);
  }
}

// Never "Join here too" or "Switch here": the bot's account is in the call already, for a session
// that isn't this one, and Google would let this one in without asking anybody.
const JOIN_BUTTON = /^(join now|ask to join)$/i;
const DISMISS_BUTTON = /^(continue without microphone and camera|got it|dismiss)$/i;

/** Runs `script` in the page, for as long as an honest page takes. */
async function ask(page: Page, script: string): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The page did not answer")), ANSWER_WITHIN_MS);
  });
  try {
    return await Promise.race([page.evaluate(script), late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readState(page: Page): Promise<MeetState> {
  return (await ask(page, "window.__xyneMeetBot.state()")) as MeetState;
}

/** What Chrome itself reports about the meeting's connection: numbers and states only. */
export async function readConnection(page: Page): Promise<Record<string, unknown>> {
  try {
    return { chrome: await ask(page, "window.__xyneMeetBot.connection()") };
  } catch (error) {
    return { pageError: (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200) };
  }
}

/** Which of the known things (MEET.SCREEN) Meet's page shows: labels of ours, never its text. */
export async function readScreen(page: Page): Promise<{ screen: string[] }> {
  const screen = await ask(page, "window.__xyneMeetBot.screen()").catch(() => ["unreadable"]);
  return { screen: screen as string[] };
}

/**
 * Meet's "Do you want people to see and hear you?" dialog (and other one-off
 * notices) can show up before or after the join click; it sits on top of the
 * page until dismissed. Never "Use microphone and camera": the bot sends nothing.
 */
async function dismissDialogs(page: Page, fields: LogFields): Promise<void> {
  const clicked = await clickIfVisible(page, DISMISS_BUTTON).catch(() => null);
  if (clicked) {
    log.info("meet_dialog_dismissed", { ...fields, button: clicked.slice(0, 60) });
    return;
  }
  const link = page.getByText(DISMISS_BUTTON).first();
  if (await link.isVisible().catch(() => false)) {
    await link.click({ timeout: 3_000 }).catch(() => undefined);
    log.info("meet_dialog_dismissed", { ...fields, button: "link" });
  }
}

/** Fields every log line of a session carries (its sessionId). */
type LogFields = Record<string, unknown>;

/**
 * Logs the pre-join and lobby screen whenever what it shows changes: which of the
 * states Meet is in and how many people it counts. Flags and counts only, no names.
 */
function stateLogger(fields: LogFields, phase: "join" | "waiting_room"): (state: MeetState) => void {
  let last = "";
  return (state) => {
    const seen = {
      inCall: state.inCall,
      nameInput: state.nameInput,
      blocked: state.blocked,
      denied: state.denied,
      notAdmitted: state.notAdmitted,
      notFound: state.notFound,
      participants: state.participants,
    };
    const key = JSON.stringify(seen);
    if (key === last) return;
    last = key;
    log.info("meet_state", { ...fields, phase, ...seen });
  };
}

async function clickIfVisible(page: Page, name: RegExp): Promise<string | null> {
  const button = page.getByRole("button", { name }).first();
  if (!(await button.isVisible().catch(() => false))) return null;
  if (!(await button.isEnabled().catch(() => false))) return null;
  const label = (await button.innerText().catch(() => "")).trim();
  await button.click({ timeout: 5_000 });
  return label;
}

/**
 * Gets from the pre-join screen into the meeting (or its lobby). The bot is always
 * signed in, so a name box means it isn't. Returns "asked" when it is waiting to be
 * admitted.
 */
export async function joinMeeting(
  page: Page,
  timeoutMs = 60_000,
  isCancelled: () => boolean = () => false,
  fields: LogFields = {},
): Promise<"joined" | "asked"> {
  const deadline = Date.now() + timeoutMs;
  const logState = stateLogger(fields, "join");
  // Let the pre-join screen settle: Meet's media dialog comes up a moment after load.
  await page.waitForTimeout(2_000);
  while (Date.now() < deadline) {
    if (isCancelled()) throw new MeetError("cancelled");
    await dismissDialogs(page, fields);
    const state = await readState(page);
    logState(state);
    if (state.inCall) return "joined";
    if (state.notFound) throw new MeetError("meeting_not_found");
    if (state.blocked) throw new MeetError("blocked", "Google refused the join (\"You can't join this video call\")");
    if (state.nameInput) throw new MeetError("not_signed_in", "Meet shows the bot signed out");
    const clicked = await clickIfVisible(page, JOIN_BUTTON).catch(() => null);
    if (clicked) {
      log.info("meet_join_clicked", { ...fields, button: clicked.slice(0, 60) });
      return /ask/i.test(clicked) ? "asked" : "joined";
    }
    await page.waitForTimeout(1_000);
  }
  throw new MeetError("join_button_not_found", "Could not find Meet's join button");
}

/** Waits in the lobby until admitted, refused, cancelled or timed out. */
export async function waitUntilInCall(
  page: Page,
  timeoutMs: number,
  isCancelled: () => boolean,
  fields: LogFields = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const logState = stateLogger(fields, "waiting_room");
  while (Date.now() < deadline) {
    if (isCancelled()) throw new MeetError("cancelled");
    await dismissDialogs(page, fields);
    const state = await readState(page);
    logState(state);
    if (state.inCall) return;
    if (state.denied) throw new MeetError("denied");
    if (state.notAdmitted) throw new MeetError("not_admitted");
    if (state.blocked) throw new MeetError("blocked");
    await page.waitForTimeout(1_000);
  }
  throw new MeetError("waiting_room_timeout");
}

/**
 * Who the page says is speaking, or null when there is no one to credit yet. A tile with no name
 * shown yet counts as no one: speakers are matched by tile id, so the first name a speaker gets is
 * theirs for the whole meeting, and a stand-in like "Participant" would stick to them.
 */
export function speakerFromPage(key: unknown, name: unknown): Speaker | null {
  if (typeof key !== "string" || !key || key.length > MAX_KEY || typeof name !== "string") return null;
  const trimmed = name.trim().slice(0, MAX_NAME);
  return trimmed ? { key, name: trimmed } : null;
}

/** Tells who Meet shows speaking (null when nobody, or when their name isn't shown yet), whenever it changes. */
export async function watchSpeaker(page: Page, onSpeaker: (speaker: Speaker | null) => void): Promise<void> {
  // A binding is callable from every frame of the page, Meet's embedded ones included: only the
  // meeting page itself (our script) may say who is speaking.
  await page.exposeBinding("__xyneSpeaker", (source, key: unknown, name: unknown) => {
    if (source.frame === page.mainFrame()) onSpeaker(speakerFromPage(key, name));
  });
  await ask(page, "window.__xyneMeetBot.watchSpeaker()");
}

export async function leaveMeeting(page: Page): Promise<void> {
  await ask(page, "window.__xyneMeetBot.stop()").catch(() => undefined);
  await page.locator('[aria-label^="Leave call"]').first().click({ timeout: 3_000 }).catch(() => undefined);
}
