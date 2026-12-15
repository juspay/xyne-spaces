import type { BrowserContext, Page } from "playwright";
import { openBrowser } from "./browser.js";
import type { Config } from "./config.js";
import { LivekitPublisher, decodePcm } from "./livekitPublisher.js";
import { log } from "./log.js";
import {
  captureScript,
  MeetError,
  joinMeeting,
  leaveMeeting,
  readState,
  startCapture,
  startChatCapture,
  postChatMessage,
  waitUntilInCall,
  type EndReason,
  type MeetState,
  type Speaker,
} from "./meetPage.js";
import { SpeakerRouter } from "./speakerRouter.js";
import { PostedMessages, replyMessages } from "./meetChat.js";
import { installSsoResponder, signInWithSso, SsoError } from "./sso.js";

export type SessionStatus = "joining" | "waiting_room" | "in_call" | "ended" | "failed";

export interface SessionRequest {
  sessionId: string;
  /** Canonical https://meet.google.com/<code> link. */
  meetingUrl: string;
}

export interface StatusEvent {
  status: SessionStatus;
  reason?: EndReason;
  message?: string;
}

export interface LivekitCredentials {
  livekitUrl: string;
  token: string;
  /** The call's end-to-end key (callKey.ts), opened in memory: never log it. */
  callKey: string;
}

/** What a session needs from the backend (backendClient.ts; a fake in tests). */
export interface SessionBackend {
  reportStatus(event: StatusEvent): Promise<void>;
  /**
   * LiveKit credentials once the bot is in the meeting: for the default participant
   * without `speaker`, or for one named after a speaker. With the call's key; without
   * one it throws, so nothing is ever published in clear.
   */
  livekitCredentials(speaker?: Speaker): Promise<LivekitCredentials>;
}

/** The LiveKit participant that gets audio nobody has been seen speaking yet. */
const DEFAULT_PARTICIPANT = "Google Meet";
const POLL_MS = 2_000;
/** Consecutive polls without the in-call UI before the bot counts as out of the meeting. */
const OUT_OF_CALL_POLLS = 5;

export interface EndTracker {
  outOfCallPolls: number;
  aloneSince: number | null;
  startedAt: number;
  /** Someone other than the bot has been in the meeting since it joined. */
  othersSeen?: boolean;
}

/**
 * Decides, from one poll of the Meet UI, whether the bot should leave. `tracker`
 * carries what earlier polls saw.
 */
export function endReasonFor(
  state: MeetState,
  tracker: EndTracker,
  now: number,
  limits: Pick<Config, "aloneTimeoutMs" | "nobodyJoinedTimeoutMs" | "maxMeetingMs">,
): EndReason | null {
  if (state.removed) return "removed";
  if (state.ended) return "meeting_ended";
  tracker.outOfCallPolls = state.inCall ? 0 : tracker.outOfCallPolls + 1;
  if (tracker.outOfCallPolls >= OUT_OF_CALL_POLLS) return "left_call";
  if (state.livekitDisconnected) return "livekit_disconnected";
  // Alone when Meet says so, or when only the bot's own tile is left (0 tiles means
  // the count can't be read, not that nobody is here). Until anyone else has shown up
  // (the bot often joins first, and people arrive late) it waits longer.
  if (state.aloneMessage || state.participants === 1) {
    tracker.aloneSince ??= now;
    const timeout = tracker.othersSeen ? limits.aloneTimeoutMs : limits.nobodyJoinedTimeoutMs;
    if (now - tracker.aloneSince >= timeout) return tracker.othersSeen ? "alone" : "nobody_joined";
  } else {
    tracker.aloneSince = null;
    if (state.participants > 1) tracker.othersSeen = true;
  }
  if (now - tracker.startedAt >= limits.maxMeetingMs) return "max_duration";
  return null;
}

/**
 * One meeting, start to finish: a fresh browser signs the bot in with SSO, joins
 * the Meet (or waits in its lobby), streams its audio into the call's LiveKit room
 * one participant per speaker, and leaves when the meeting is over. Every step is
 * reported to the backend.
 */
export class MeetSession {
  status: SessionStatus = "joining";
  private cancelled = false;
  private publisher: LivekitPublisher | null = null;
  private router: SpeakerRouter | null = null;

  constructor(
    readonly request: SessionRequest,
    private readonly config: Config,
    private readonly backend: SessionBackend,
  ) {}

  cancel(): void {
    this.cancelled = true;
  }

  get isActive(): boolean {
    return this.status !== "ended" && this.status !== "failed";
  }

  async run(): Promise<void> {
    const { sessionId, meetingUrl } = this.request;
    let context: BrowserContext | null = null;
    let page: Page | null = null;
    try {
      await this.setStatus("joining");
      const sso = this.config.sso;
      if (!sso) throw new MeetError("sso_failed", "SSO is not configured (SSO_EMAIL)");
      context = await openBrowser(this.config);
      await context.addInitScript({ content: captureScript(this.config.botDisplayName) });
      page = await context.newPage();

      // Each meeting signs in afresh in its own browser: nothing to keep or expire.
      const lastSsoError = await installSsoResponder(page, sso);
      await signInWithSso(page, sso, meetingUrl, lastSsoError);
      this.throwIfCancelled();
      if (!page.url().startsWith(meetingUrl)) {
        await page.goto(meetingUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
      }

      if ((await joinMeeting(page)) === "asked") await this.setStatus("waiting_room");
      // Even after "Join now" Meet can still be connecting ("Still trying to get in…", with
      // its media dialog on top): wait until really in, dismissing dialogs meanwhile.
      await waitUntilInCall(page, this.config.waitingRoomTimeoutMs, () => this.cancelled);
      this.throwIfCancelled();

      // The backend makes the LiveKit room's participants only now, so a bot stuck in
      // the lobby never leaves a "live" recording behind.
      await this.startStreaming(page);
      await this.setStatus("in_call");

      const reason = await this.watch(page);
      await this.finish(page, "ended", reason);
    } catch (error) {
      const reason: EndReason = error instanceof MeetError ? error.reason : error instanceof SsoError ? "sso_failed" : "error";
      const message = error instanceof Error ? error.message : String(error);
      // Cancelling is a normal end, not a failure.
      if (reason !== "cancelled") log.warn("session_failed", { sessionId, reason, message });
      await this.finish(page, reason === "cancelled" ? "ended" : "failed", reason, reason === "cancelled" ? undefined : message);
    } finally {
      await context?.close().catch(() => undefined);
    }
  }

  private throwIfCancelled(): void {
    if (this.cancelled) throw new MeetError("cancelled");
  }

  private async startStreaming(page: Page): Promise<void> {
    const { sessionId } = this.request;
    const publisher = new LivekitPublisher(sessionId, DEFAULT_PARTICIPANT);
    this.publisher = publisher;
    await publisher.connect(() => this.credentials());
    this.router = new SpeakerRouter(sessionId, publisher, (speaker) => {
      const sink = new LivekitPublisher(sessionId, speaker.name);
      // A speaker whose connection fails falls back to the default participant.
      void sink.connect(() => this.credentials(speaker)).catch(() => undefined);
      return sink;
    });
    const router = this.router;
    await startCapture(page, (base64Pcm, speaker) => router.push(decodePcm(base64Pcm), speaker));
    if (this.config.captureChat) {
      // The chat is extra: a meeting whose chat can't be read is still transcribed.
      let messages = 0;
      // What the bot posted (answers): read back from the chat once, as its own, never a question.
      const posted = new PostedMessages();
      const botName = this.config.botDisplayName || "Xyne Automatic";
      await startChatCapture(page, (message) => {
        const whose = posted.classify(message.text);
        if (whose === "copy") return;
        publisher.sendChat(whose === "own" ? { ...message, sender: botName, own: true } : message);
        messages++;
        // Counts only: never who wrote what.
        log.info("meet_chat_captured", { sessionId, messages });
      }).catch((error: unknown) => log.warn("meet_chat_unavailable", { sessionId, error: String(error) }));
      // "@xyne" answers from the agent, posted one after another.
      let posting: Promise<unknown> = Promise.resolve();
      publisher.onChatReply((reply) => {
        posting = posting.then(async () => {
          let sent = 0;
          for (const text of replyMessages(reply)) {
            posted.remember(text);
            if (!(await postChatMessage(page, text))) break;
            sent++;
          }
          // Counts only, never the answer.
          log.info(sent ? "meet_chat_answer_posted" : "meet_chat_answer_not_posted", { sessionId, parts: sent });
        });
      });
    }
  }

  private async credentials(speaker?: Speaker): Promise<LivekitCredentials> {
    const credentials = await this.backend.livekitCredentials(speaker);
    return this.config.livekitUrlOverride ? { ...credentials, livekitUrl: this.config.livekitUrlOverride } : credentials;
  }

  private async watch(page: Page): Promise<EndReason> {
    const { sessionId } = this.request;
    const tracker: EndTracker = { outOfCallPolls: 0, aloneSince: null, startedAt: Date.now() };
    let lastSeen = "";
    for (;;) {
      if (this.cancelled) return "cancelled";
      if (page.isClosed()) return "left_call";
      const pageState = await readState(page).catch(() => null);
      if (pageState) {
        const state = { ...pageState, livekitDisconnected: this.publisher?.disconnected ?? false };
        const seen = { inCall: state.inCall, participants: state.participants, alone: state.aloneMessage, speaker: state.speaker };
        const seenKey = JSON.stringify(seen);
        if (seenKey !== lastSeen) {
          lastSeen = seenKey;
          log.info("meeting_state", { sessionId, ...seen });
        }
        const reason = endReasonFor(state, tracker, Date.now(), this.config);
        if (reason) return reason;
      }
      await page.waitForTimeout(POLL_MS).catch(() => undefined);
    }
  }

  /** Leaves the meeting, flushes the audio and reports the final status. */
  private async finish(page: Page | null, status: "ended" | "failed", reason: EndReason, message?: string): Promise<void> {
    if (page && !page.isClosed()) await leaveMeeting(page).catch(() => undefined);
    await this.router?.close().catch(() => undefined);
    await this.publisher?.close().catch(() => undefined);
    await this.setStatus(status, reason, message);
  }

  private async setStatus(status: SessionStatus, reason?: EndReason, message?: string): Promise<void> {
    const { sessionId } = this.request;
    this.status = status;
    log.info("session_status", { sessionId, status, reason });
    await this.backend
      .reportStatus({ status, ...(reason && { reason }), ...(message && { message }) })
      .catch((error: unknown) => log.warn("status_report_failed", { sessionId, status, error: String(error) }));
  }
}
