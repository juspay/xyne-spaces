import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import type { ChatMessage } from "./meetChat.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** A meeting participant, as identified by their tile in the Meet page. */
export interface Speaker {
  /** Meet's participant id: stable for the meeting. */
  key: string;
  /** Their name as Meet shows it. */
  name: string;
}

const CAPTURE_SOURCE = readFileSync(path.join(here, "inpage", "meet-capture.js"), "utf8");

/**
 * Runs in the Meet page before Meet's own code: see inpage/meet-capture.js. `botName` is
 * how Meet names the bot's own account, so its tile is never taken for a speaker.
 */
export function captureScript(botName: string): string {
  return `window.__xyneBotName = ${JSON.stringify(botName)};\n${CAPTURE_SOURCE}`;
}

/** What the meeting UI currently shows; produced by `state()` in inpage/meet-capture.js. */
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
  /** Who Meet currently shows as speaking, once capture has started. */
  speaker: string | null;
  remoteAudioTracks: number;
  /** Not from the page: set by the session from its LiveKit connection. */
  livekitDisconnected: boolean;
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
  | "livekit_disconnected"
  | "cancelled"
  | "error";

export class MeetError extends Error {
  constructor(readonly reason: EndReason, message?: string) {
    super(message ?? reason);
  }
}

// Never "Switch here": when the bot's account is already in the call on another
// device, that button moves that person out of the meeting.
const JOIN_BUTTON = /^(join now|ask to join|join here too|join anyway)$/i;
const DISMISS_BUTTON = /^(continue without microphone and camera|got it|dismiss)$/i;

export async function readState(page: Page): Promise<MeetState> {
  return (await page.evaluate("window.__xyneMeetBot.state()")) as MeetState;
}

/**
 * Meet's "Do you want people to see and hear you?" dialog (and other one-off
 * notices) can show up before or after the join click; it sits on top of the
 * page until dismissed. Never "Use microphone and camera": the bot sends nothing.
 */
async function dismissDialogs(page: Page): Promise<void> {
  if (await clickIfVisible(page, DISMISS_BUTTON).catch(() => null)) return;
  const link = page.getByText(DISMISS_BUTTON).first();
  if (await link.isVisible().catch(() => false)) await link.click({ timeout: 3_000 }).catch(() => undefined);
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
export async function joinMeeting(page: Page, timeoutMs = 60_000): Promise<"joined" | "asked"> {
  const deadline = Date.now() + timeoutMs;
  // Let the pre-join screen settle: Meet's media dialog comes up a moment after load.
  await page.waitForTimeout(2_000);
  while (Date.now() < deadline) {
    await dismissDialogs(page);
    const state = await readState(page);
    if (state.inCall) return "joined";
    if (state.notFound) throw new MeetError("meeting_not_found");
    if (state.blocked) throw new MeetError("blocked", "Google refused the join (\"You can't join this video call\")");
    if (state.nameInput) throw new MeetError("not_signed_in", "Meet shows the bot signed out");
    const clicked = await clickIfVisible(page, JOIN_BUTTON).catch(() => null);
    if (clicked) return /ask/i.test(clicked) ? "asked" : "joined";
    await page.waitForTimeout(1_000);
  }
  throw new MeetError("join_button_not_found", "Could not find Meet's join button");
}

/** Waits in the lobby until admitted, refused, cancelled or timed out. */
export async function waitUntilInCall(page: Page, timeoutMs: number, isCancelled: () => boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isCancelled()) throw new MeetError("cancelled");
    await dismissDialogs(page);
    const state = await readState(page);
    if (state.inCall) return;
    if (state.denied) throw new MeetError("denied");
    if (state.notAdmitted) throw new MeetError("not_admitted");
    if (state.blocked) throw new MeetError("blocked");
    await page.waitForTimeout(1_000);
  }
  throw new MeetError("waiting_room_timeout");
}

/**
 * The speaker an audio chunk from the page is tagged with, or null when there is no one
 * to credit yet. A tile with no name shown yet counts as no one: speakers are matched by
 * tile id, so the first name a speaker gets is theirs for the whole meeting, and a stand-in
 * like "Participant" would stick to them.
 */
export function speakerFromPage(key: unknown, name: unknown): Speaker | null {
  if (typeof key !== "string" || !key || typeof name !== "string") return null;
  const trimmed = name.trim();
  return trimmed ? { key, name: trimmed } : null;
}

/**
 * Starts handing the meeting's mixed audio to `onAudio`: base64 16-bit mono PCM at
 * 48 kHz, tagged with who Meet shows as speaking (null when nobody, or when their name
 * isn't shown yet).
 */
export async function startCapture(
  page: Page,
  onAudio: (base64Pcm: string, speaker: Speaker | null) => void,
): Promise<void> {
  // A binding is callable from every frame of the page, Meet's embedded ones included: only the
  // meeting page itself (our capture script) may hand over audio and say who is speaking.
  await page.exposeBinding("__xyneAudio", (source, base64Pcm: unknown, key: unknown, name: unknown) => {
    if (source.frame !== page.mainFrame() || typeof base64Pcm !== "string") return;
    onAudio(base64Pcm, speakerFromPage(key, name));
  });
  await page.evaluate("window.__xyneMeetBot.startCapture()");
}

/** The most a chat message carries (the agent bounds them the same way). */
const CHAT_LIMITS = { id: 200, sender: 200, text: 8000 } as const;

/**
 * A chat message as the page hands it over, checked and bounded, or null when it isn't one.
 * A message whose sender Meet doesn't show is kept as "Unknown".
 */
export function chatMessageFromPage(id: unknown, sender: unknown, text: unknown, sentAt: unknown): ChatMessage | null {
  if (typeof id !== "string" || typeof text !== "string" || typeof sentAt !== "number") return null;
  const cleanId = id.trim().slice(0, CHAT_LIMITS.id);
  const cleanText = text.trim().slice(0, CHAT_LIMITS.text);
  if (!cleanId || !cleanText || !Number.isFinite(sentAt) || sentAt <= 0) return null;
  const cleanSender = (typeof sender === "string" ? sender.trim() : "").slice(0, CHAT_LIMITS.sender) || "Unknown";
  return { id: cleanId, sender: cleanSender, text: cleanText, sentAt: Math.round(sentAt) };
}

/**
 * Opens the meeting's chat panel and hands each message to `onMessage`, once. The bot posts in
 * the chat only to answer an "@xyne" question (postChatMessage).
 */
export async function startChatCapture(page: Page, onMessage: (message: ChatMessage) => void): Promise<void> {
  // Like the audio: only the meeting page itself (our capture script) may hand over chat.
  await page.exposeBinding("__xyneChat", (source, id: unknown, sender: unknown, text: unknown, sentAt: unknown) => {
    if (source.frame !== page.mainFrame()) return;
    const message = chatMessageFromPage(id, sender, text, sentAt);
    if (message) onMessage(message);
  });
  await page.evaluate("window.__xyneMeetBot.startChat()");
}

/** Meet's box for a new chat message ("Send a message", "Send a message to everyone"). */
const CHAT_INPUT = 'textarea[aria-label^="Send a message"]';

/**
 * Types `text` into the meeting's chat and sends it. False when Meet doesn't take it (the chat
 * panel can't be shown, or the host turned chat off for participants).
 */
export async function postChatMessage(page: Page, text: string): Promise<boolean> {
  const input = page.locator(CHAT_INPUT).first();
  try {
    if (!(await input.isVisible())) {
      await page.locator('[aria-label^="Chat with everyone"]').first().click({ timeout: 3_000 });
    }
    await input.fill(text, { timeout: 5_000 });
    await input.press("Enter", { timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}

export async function leaveMeeting(page: Page): Promise<void> {
  // The last messages are handed over before the bot leaves.
  await page.evaluate("window.__xyneMeetBot.stopChat()").catch(() => undefined);
  await page.evaluate("window.__xyneMeetBot.stopCapture()").catch(() => undefined);
  await page.locator('[aria-label^="Leave call"]').first().click({ timeout: 3_000 }).catch(() => undefined);
}
