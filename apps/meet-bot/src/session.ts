import type { BrowserContext, Page } from "playwright";
import { readAudioDevice, readPageAudio } from "./audioDiagnostics.js";
import { openBrowser } from "./browser.js";
import type { Config } from "./config.js";
import { LivekitMedia } from "./livekitMedia.js";
import { log } from "./log.js";
import type { MeetingMedia } from "./meetingMedia.js";
import {
  captureScript,
  MeetError,
  joinMeeting,
  leaveMeeting,
  readScreen,
  readState,
  waitUntilInCall,
  type EndReason,
  type MeetState,
  type Speaker,
} from "./meetPage.js";
import { tracePage, traceBrowser } from "./pageTrace.js";
import { redact } from "./redact.js";
import { RelayMedia } from "./relayMedia.js";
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
  /** The call's ticket for the gateway's Meet relay: sealed, so the bot can't read it. */
  meetTicket(): Promise<string>;
}

const POLL_MS = 2_000;
/** How often an in-call session logs how much audio it has captured. */
const AUDIO_STATS_MS = 60_000;
/** The first of those comes sooner, so a short test call shows whether audio works. */
const FIRST_AUDIO_STATS_MS = 10_000;
/** The backend's limit on a status message (internal-api/meet-bot contract). */
export const MAX_STATUS_MESSAGE = 1_000;

/** A status message cut to what the backend accepts, so the report itself isn't refused. */
export function statusMessage(message: string): string {
  return message.length <= MAX_STATUS_MESSAGE ? message : `${message.slice(0, MAX_STATUS_MESSAGE - 1)}…`;
}

/** The steps of a session, logged as `session_step` with the time since it started. */
export type SessionStep =
  | "browser_launch"
  | "sso_sign_in"
  | "open_meeting"
  | "join"
  | "waiting_room"
  | "start_streaming"
  | "in_call"
  | "leaving";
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
  if (state.mediaLost) return state.mediaLost;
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
 * the Meet (or waits in its lobby), has its audio transcribed (meetingMedia.ts), and
 * leaves when the meeting is over. Every step is reported to the backend.
 */
export class MeetSession {
  status: SessionStatus = "joining";
  private cancelled = false;
  private readonly media: MeetingMedia;
  private readonly startedAt = Date.now();
  private step: SessionStep | "starting" = "starting";
  private audioStatsAt = 0;
  private nextAudioStatsAt = 0;

  constructor(
    readonly request: SessionRequest,
    private readonly config: Config,
    private readonly backend: SessionBackend,
  ) {
    this.media = config.meetRelayUrl
      ? new RelayMedia(request.sessionId, backend, config.meetRelayUrl)
      : new LivekitMedia(request.sessionId, backend, config.livekitUrlOverride);
  }

  cancel(): void {
    this.cancelled = true;
  }

  get isActive(): boolean {
    return this.status !== "ended" && this.status !== "failed";
  }

  /** The fields every log line of this session carries. */
  private get fields(): { sessionId: string } {
    return { sessionId: this.request.sessionId };
  }

  /** Logs the start of a step, with the time since the session started. */
  private enter(step: SessionStep): void {
    this.step = step;
    log.info("session_step", { ...this.fields, step, elapsedMs: Date.now() - this.startedAt });
  }

  async run(): Promise<void> {
    const { meetingUrl } = this.request;
    const fields = this.fields;
    let context: BrowserContext | null = null;
    let page: Page | null = null;
    try {
      await this.setStatus("joining");
      const sso = this.config.sso;
      if (!sso) throw new MeetError("sso_failed", "SSO is not configured (SSO_EMAIL)");

      this.enter("browser_launch");
      const launchStart = Date.now();
      const direct = await this.media.prepare();
      context = await openBrowser(this.config, direct);
      log.info("browser_launched", {
        ...fields,
        ms: Date.now() - launchStart,
        version: context.browser()?.version(),
        sandbox: this.config.chromeSandbox,
        proxy: Boolean(this.config.browserProxy),
      });
      traceBrowser(context, fields);
      await this.media.install(context);
      await context.addInitScript({ content: captureScript(this.config.botDisplayName) });
      page = await context.newPage();
      const pageTrace = tracePage(page, fields);

      // Each meeting signs in afresh in its own browser: nothing to keep or expire.
      this.enter("sso_sign_in");
      const lastSsoError = await installSsoResponder(page, sso);
      await signInWithSso(page, sso, meetingUrl, lastSsoError, undefined, { fields, page: pageTrace });
      this.throwIfCancelled();

      this.enter("open_meeting");
      if (!page.url().startsWith(meetingUrl)) {
        await page.goto(meetingUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
      }

      this.enter("join");
      if ((await joinMeeting(page, undefined, fields)) === "asked") {
        this.enter("waiting_room");
        await this.setStatus("waiting_room");
      }
      // Even after "Join now" Meet can still be connecting ("Still trying to get in…", with
      // its media dialog on top): wait until really in, dismissing dialogs meanwhile.
      await waitUntilInCall(page, this.config.waitingRoomTimeoutMs, () => this.cancelled, fields);
      this.throwIfCancelled();

      this.enter("start_streaming");
      await this.media.start(page);
      this.audioStatsAt = Date.now();
      this.nextAudioStatsAt = this.audioStatsAt + FIRST_AUDIO_STATS_MS;
      this.enter("in_call");
      await this.setStatus("in_call");

      const reason = await this.watch(page);
      await this.finish(page, "ended", reason);
    } catch (error) {
      const reason: EndReason = error instanceof MeetError ? error.reason : error instanceof SsoError ? "sso_failed" : "error";
      // Redacted here too: it goes to the backend, which stores and logs it.
      const message = redact(error instanceof Error ? error.message : String(error));
      // Cancelling is a normal end, not a failure. The full message is logged; the
      // backend gets it cut to its limit.
      if (reason !== "cancelled") {
        log.warn("session_failed", { ...fields, reason, step: this.step, elapsedMs: Date.now() - this.startedAt, message });
        // A failed join is usually Meet's media not connecting: what Chrome says about both.
        if (page && !page.isClosed() && (this.step === "join" || this.step === "waiting_room")) {
          log.warn("meet_join_diagnostics", { ...fields, ...(await readScreen(page)), ...(await readPageAudio(page)) });
        }
      }
      await this.finish(page, reason === "cancelled" ? "ended" : "failed", reason, reason === "cancelled" ? undefined : message);
    } finally {
      await context?.close().catch(() => undefined);
    }
  }

  private throwIfCancelled(): void {
    if (this.cancelled) throw new MeetError("cancelled");
  }

  private async watch(page: Page): Promise<EndReason> {
    const { sessionId } = this.request;
    const tracker: EndTracker = { outOfCallPolls: 0, aloneSince: null, startedAt: Date.now() };
    let lastSeen = "";
    for (;;) {
      if (this.cancelled) return "cancelled";
      if (page.isClosed()) return "left_call";
      if (Date.now() >= this.nextAudioStatsAt) await this.logAudioStats(page);
      const pageState = await readState(page).catch(() => null);
      if (pageState) {
        const state = { ...pageState, mediaLost: this.media.lost };
        const seen = {
          inCall: state.inCall,
          participants: state.participants,
          alone: state.aloneMessage,
          // Whether someone is shown speaking, not who: participants' names stay out of logs.
          speaking: Boolean(state.speaker),
          remoteAudioTracks: state.remoteAudioTracks,
          mediaLost: state.mediaLost,
        };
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

  /**
   * How much of the meeting was heard in the last `periodMs`. `audio_path` then says where
   * the sound stands inside Chrome (README.md). Numbers only, never audio.
   */
  private async logAudioStats(page: Page | null): Promise<void> {
    log.info("audio_stats", { ...this.fields, periodMs: Date.now() - this.audioStatsAt, ...this.media.stats(), mediaLost: this.media.lost });
    this.audioStatsAt = Date.now();
    this.nextAudioStatsAt = this.audioStatsAt + AUDIO_STATS_MS;
    if (!page || page.isClosed()) return;
    const [chrome, device] = await Promise.all([readPageAudio(page), readAudioDevice()]);
    log.info("audio_path", { ...this.fields, ...chrome, ...device });
  }

  /** Leaves the meeting, flushes the audio and reports the final status. */
  private async finish(page: Page | null, status: "ended" | "failed", reason: EndReason, message?: string): Promise<void> {
    if (this.step === "in_call") await this.logAudioStats(page);
    this.enter("leaving");
    if (page && !page.isClosed()) await leaveMeeting(page).catch(() => undefined);
    await this.media.close();
    await this.setStatus(status, reason, message);
    log.info("session_finished", { ...this.fields, status, reason, durationMs: Date.now() - this.startedAt });
  }

  private async setStatus(status: SessionStatus, reason?: EndReason, message?: string): Promise<void> {
    const fields = this.fields;
    this.status = status;
    log.info("session_status", { ...fields, status, reason });
    await this.backend
      .reportStatus({ status, ...(reason && { reason }), ...(message && { message: statusMessage(message) }) })
      .catch((error: unknown) => log.warn("status_report_failed", { ...fields, status, error: String(error) }));
  }
}
