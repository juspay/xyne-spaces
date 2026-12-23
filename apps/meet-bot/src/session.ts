import type { BrowserContext, Page } from "playwright";
import { LevelMeter, readAudioDevice, readPageAudio } from "./audioDiagnostics.js";
import { openBrowser } from "./browser.js";
import type { Config } from "./config.js";
import { LivekitPublisher, decodePcm } from "./livekitPublisher.js";
import { log } from "./log.js";
import {
  captureScript,
  MeetError,
  joinMeeting,
  leaveMeeting,
  readScreen,
  readState,
  startCapture,
  waitUntilInCall,
  type EndReason,
  type MeetState,
  type Speaker,
} from "./meetPage.js";
import { tracePage, traceBrowser } from "./pageTrace.js";
import { redact } from "./redact.js";
import { SpeakerRouter } from "./speakerRouter.js";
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
  private readonly startedAt = Date.now();
  private step: SessionStep | "starting" = "starting";
  /** Audio handed over by the page since the last `audio_stats` line. */
  private audio = { chunks: 0, samples: 0, withSpeaker: 0, level: new LevelMeter() };
  private audioStatsAt = 0;
  private nextAudioStatsAt = 0;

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
      context = await openBrowser(this.config);
      log.info("browser_launched", {
        ...fields,
        ms: Date.now() - launchStart,
        version: context.browser()?.version(),
        sandbox: this.config.chromeSandbox,
        proxy: Boolean(this.config.browserProxy),
      });
      traceBrowser(context, fields);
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

      // The backend makes the LiveKit room's participants only now, so a bot stuck in
      // the lobby never leaves a "live" recording behind.
      this.enter("start_streaming");
      await this.startStreaming(page);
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

  private async startStreaming(page: Page): Promise<void> {
    const { sessionId } = this.request;
    const publisher = new LivekitPublisher(sessionId, "default");
    this.publisher = publisher;
    await publisher.connect(() => this.credentials());
    this.router = new SpeakerRouter(sessionId, publisher, (speaker) => {
      const sink = new LivekitPublisher(sessionId, "speaker");
      // A speaker whose connection fails falls back to the default participant.
      void sink.connect(() => this.credentials(speaker)).catch(() => undefined);
      return sink;
    });
    const router = this.router;
    this.audioStatsAt = Date.now();
    this.nextAudioStatsAt = this.audioStatsAt + FIRST_AUDIO_STATS_MS;
    await startCapture(page, (base64Pcm, speaker) => {
      const samples = decodePcm(base64Pcm);
      this.audio.chunks += 1;
      this.audio.samples += samples.length;
      this.audio.level.add(samples);
      if (speaker) this.audio.withSpeaker += 1;
      router.push(samples, speaker);
    });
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
      if (Date.now() >= this.nextAudioStatsAt) await this.logAudioStats(page);
      const pageState = await readState(page).catch(() => null);
      if (pageState) {
        const state = { ...pageState, livekitDisconnected: this.publisher?.disconnected ?? false };
        const seen = {
          inCall: state.inCall,
          participants: state.participants,
          alone: state.aloneMessage,
          // Whether someone is shown speaking, not who: participants' names stay out of logs.
          speaking: Boolean(state.speaker),
          remoteAudioTracks: state.remoteAudioTracks,
          livekitDisconnected: state.livekitDisconnected,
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
   * How much meeting audio the page handed over in the last `periodMs` and how loud it was:
   * no chunks, or null levels, while people talk means nothing reaches the transcript.
   * `audio_path` then says where it stopped (README.md). Numbers only, never audio.
   */
  private async logAudioStats(page: Page | null): Promise<void> {
    const { chunks, samples, withSpeaker, level } = this.audio;
    const periodMs = Date.now() - this.audioStatsAt;
    log.info("audio_stats", {
      ...this.fields,
      periodMs,
      chunks,
      audioSeconds: Math.round(samples / 48_000),
      chunksWithSpeaker: withSpeaker,
      ...level.read(),
      livekitDisconnected: this.publisher?.disconnected ?? false,
    });
    this.audio = { chunks: 0, samples: 0, withSpeaker: 0, level: new LevelMeter() };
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
    await this.router?.close().catch(() => undefined);
    await this.publisher?.close().catch(() => undefined);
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
