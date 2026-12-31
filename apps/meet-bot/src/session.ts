import type { Page } from "playwright-core";
import type { Config } from "./config.js";
import { log } from "./log.js";
import {
  MeetError,
  joinMeeting,
  leaveMeeting,
  readConnection,
  readScreen,
  readState,
  waitUntilInCall,
  watchScript,
  type EndReason,
  type MeetState,
} from "./meetPage.js";
import { tracePage, traceBrowser } from "./pageTrace.js";
import { redact } from "./redact.js";
import { Relay } from "./relay.js";
import { type BorrowedBrowser, borrowBrowser, NoRunnerError } from "./runner.js";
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

/** What a session needs from the backend (backendClient.ts; a fake in tests). */
export interface SessionBackend {
  /** `leave`: someone stopped the bot, or the backend is done with the session. */
  reportStatus(event: StatusEvent): Promise<{ leave: boolean }>;
  /** The call's ticket for the Meet relay: sealed, so the bot can't read it. */
  meetTicket(): Promise<string>;
}

const POLL_MS = 2_000;
/** How often the backend hears that the session goes on, and the bot whether it is to leave. */
const CHECK_IN_MS = 5_000;
/** How long the bot has to leave by itself once told to, before its browser is taken away. */
const LEAVE_WITHIN_MS = 30_000;
/** A page that says nothing for this long is hung, or hides something. */
const UNRESPONSIVE_MS = 60_000;
/** Signing in and joining, on top of the waiting room and the meeting. */
const OVERHEAD_MS = 5 * 60_000;
/** How often an in-call session logs how much of the meeting was heard. */
const STATS_MS = 60_000;
/** The first of those comes sooner, so a short test call shows whether audio works. */
const FIRST_STATS_MS = 10_000;
/** The backend's limit on a status message (internal-api/meet-bot contract). */
export const MAX_STATUS_MESSAGE = 1_000;

/** A status message cut to what the backend accepts, so the report itself isn't refused. */
export function statusMessage(message: string): string {
  return message.length <= MAX_STATUS_MESSAGE ? message : `${message.slice(0, MAX_STATUS_MESSAGE - 1)}…`;
}

/** The steps of a session, logged as `session_step` with the time since it started. */
export type SessionStep =
  | "borrow_browser"
  | "sso_sign_in"
  | "open_meeting"
  | "join"
  | "waiting_room"
  | "in_call"
  | "leaving";
/** Consecutive polls without the in-call UI before the bot counts as out of the meeting. */
const OUT_OF_CALL_POLLS = 5;
/** Enough of them for Meet's notice that the meeting is over to be believed. */
const NOTICE_POLLS = 2;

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
  tracker.outOfCallPolls = state.inCall ? 0 : tracker.outOfCallPolls + 1;
  // Only once the call controls are gone too: what a page says can be somebody's doing.
  if (tracker.outOfCallPolls >= NOTICE_POLLS) {
    if (state.removed) return "removed";
    if (state.ended) return "meeting_ended";
  }
  if (tracker.outOfCallPolls >= OUT_OF_CALL_POLLS) return "left_call";
  if (state.mediaLost) return state.mediaLost;
  // Alone when only the bot's own tile is left, or, when the tiles can't be read (0), when Meet
  // says so. Until anyone else has shown up
  // (the bot often joins first, and people arrive late) it waits longer.
  if (state.participants === 1 || (state.participants === 0 && state.aloneMessage)) {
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
 * One meeting, start to finish: the relay is handed the meeting, a borrowed browser signs the bot in
 * with SSO, joins the Meet (or waits in its lobby), and leaves when the meeting is over. Every step
 * is reported to the backend, and every few seconds that it goes on.
 *
 * No step can outlast the session's time: a timer of its own takes the browser away (`dismiss`),
 * and whatever still waited on the page fails.
 */
export class MeetSession {
  status: SessionStatus = "joining";
  private cancelled = false;
  /** Set once the browser is taken away: why. */
  private dismissed: EndReason | null = null;
  private browser: BorrowedBrowser | null = null;
  private readonly relay: Relay;
  private readonly startedAt = Date.now();
  private step: SessionStep | "starting" = "starting";
  private statsAt = 0;
  private nextStatsAt = 0;

  constructor(
    readonly request: SessionRequest,
    private readonly config: Config,
    private readonly backend: SessionBackend,
    private readonly borrow: typeof borrowBrowser = borrowBrowser,
  ) {
    this.relay = new Relay(request.sessionId, backend, config.meetRelayUrl);
  }

  /** Leaves the meeting; if the page won't let it within seconds, by losing its browser. */
  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    setTimeout(() => this.dismiss("cancelled"), LEAVE_WITHIN_MS).unref();
  }

  get isActive(): boolean {
    return this.status !== "ended" && this.status !== "failed";
  }

  private dismiss(reason: EndReason): void {
    this.dismissed ??= reason;
    this.browser?.giveBack();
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
    const { waitingRoomTimeoutMs, maxMeetingMs } = this.config;
    const timeUp = setTimeout(() => this.dismiss("max_duration"), OVERHEAD_MS + waitingRoomTimeoutMs + maxMeetingMs);
    const checkIn = setInterval(() => void this.report({ status: this.status }), CHECK_IN_MS);
    let page: Page | null = null;
    try {
      await this.setStatus("joining");
      page = await this.openMeeting();
      this.throwIfOver();
      const reason = await this.watch(page);
      await this.finish(page, "ended", reason);
    } catch (error) {
      const reason = this.reasonFor(error);
      // Redacted here too: it goes to the backend, which stores and logs it.
      const message = redact(error instanceof Error ? error.message : String(error));
      // Cancelling is a normal end, not a failure. The full message is logged; the
      // backend gets it cut to its limit.
      if (reason !== "cancelled") {
        log.warn("session_failed", { ...this.fields, reason, step: this.step, elapsedMs: Date.now() - this.startedAt, message });
        // A failed join is usually Meet's media not connecting: what Chrome says about both.
        if (page && !page.isClosed() && (this.step === "join" || this.step === "waiting_room")) {
          log.warn("meet_join_diagnostics", { ...this.fields, ...(await readScreen(page)), ...(await readConnection(page)) });
        }
      }
      const ended = reason === "cancelled" || reason === "max_duration";
      await this.finish(page, ended ? "ended" : "failed", reason, ended ? undefined : message);
    } finally {
      clearTimeout(timeUp);
      clearInterval(checkIn);
      this.browser?.giveBack();
    }
  }

  private reasonFor(error: unknown): EndReason {
    if (this.dismissed) return this.dismissed;
    if (this.cancelled) return "cancelled";
    if (error instanceof MeetError) return error.reason;
    if (error instanceof SsoError) return "sso_failed";
    return error instanceof NoRunnerError ? "bot_busy" : "error";
  }

  /** From nothing to being in the meeting. */
  private async openMeeting(): Promise<Page> {
    const { config, fields } = this;
    const { sessionId, meetingUrl } = this.request;
    if (!config.sso) throw new MeetError("sso_failed", "SSO is not configured (SSO_EMAIL)");

    this.enter("borrow_browser");
    const relay = await this.relay.open();
    this.throwIfOver();
    const { context } = (this.browser = await this.borrow(config, sessionId, relay));
    this.throwIfOver();
    log.info("browser_borrowed", { ...fields, version: context.browser()?.version() });
    traceBrowser(context, fields);
    await this.relay.install(context);
    await context.addInitScript({ content: watchScript(config.botDisplayName) });
    const page = await context.newPage();
    const pageTrace = tracePage(page, fields);

    // Each meeting signs in afresh in its own browser: nothing to keep or expire.
    this.enter("sso_sign_in");
    const lastSsoError = await installSsoResponder(page, config.sso);
    await signInWithSso(page, config.sso, meetingUrl, lastSsoError, undefined, { fields, page: pageTrace });
    this.throwIfOver();

    this.enter("open_meeting");
    if (!page.url().startsWith(meetingUrl)) {
      await page.goto(meetingUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    }

    this.enter("join");
    if ((await joinMeeting(page, undefined, () => this.cancelled, fields)) === "asked") {
      this.enter("waiting_room");
      await this.setStatus("waiting_room");
    }
    // Even after "Join now" Meet can still be connecting ("Still trying to get in…", with
    // its media dialog on top): wait until really in, dismissing dialogs meanwhile.
    await waitUntilInCall(page, config.waitingRoomTimeoutMs, () => this.cancelled, fields);
    this.throwIfOver();
    await this.relay.start(page);
    this.statsAt = Date.now();
    this.nextStatsAt = this.statsAt + FIRST_STATS_MS;
    this.enter("in_call");
    await this.setStatus("in_call");
    return page;
  }

  private throwIfOver(): void {
    if (this.dismissed) throw new MeetError(this.dismissed);
    if (this.cancelled) throw new MeetError("cancelled");
  }

  private async watch(page: Page): Promise<EndReason> {
    const tracker: EndTracker = { outOfCallPolls: 0, aloneSince: null, startedAt: Date.now() };
    let lastSeen = "";
    let answeredAt = Date.now();
    for (;;) {
      this.throwIfOver();
      if (page.isClosed()) return "left_call";
      if (Date.now() >= this.nextStatsAt) await this.logStats(page);
      const pageState = await readState(page).catch(() => null);
      if (pageState) {
        answeredAt = Date.now();
        const state = { ...pageState, mediaLost: this.relay.lost };
        const seen = {
          inCall: state.inCall,
          participants: state.participants,
          alone: state.aloneMessage,
          // Whether someone is shown speaking, not who: participants' names stay out of logs.
          speaking: Boolean(state.speaker),
          mediaLost: state.mediaLost,
        };
        const seenKey = JSON.stringify(seen);
        if (seenKey !== lastSeen) {
          lastSeen = seenKey;
          log.info("meeting_state", { ...this.fields, ...seen });
        }
        const reason = endReasonFor(state, tracker, Date.now(), this.config);
        if (reason) return reason;
      } else if (Date.now() - answeredAt > UNRESPONSIVE_MS) {
        throw new MeetError("page_unresponsive");
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  /** How much of the meeting the relay heard in the last `periodMs`, and how Meet's connection is. */
  private async logStats(page: Page): Promise<void> {
    log.info("audio_stats", { ...this.fields, periodMs: Date.now() - this.statsAt, ...this.relay.stats(), mediaLost: this.relay.lost });
    this.statsAt = Date.now();
    this.nextStatsAt = this.statsAt + STATS_MS;
    log.info("meet_connection", { ...this.fields, ...(await readConnection(page)) });
  }

  /** Leaves the meeting and reports the final status. */
  private async finish(page: Page | null, status: "ended" | "failed", reason: EndReason, message?: string): Promise<void> {
    if (page && !page.isClosed()) {
      if (this.step === "in_call") await this.logStats(page);
      this.enter("leaving");
      await leaveMeeting(page).catch(() => undefined);
    }
    this.relay.close();
    await this.setStatus(status, reason, message);
    log.info("session_finished", { ...this.fields, status, reason, durationMs: Date.now() - this.startedAt });
  }

  private async setStatus(status: SessionStatus, reason?: EndReason, message?: string): Promise<void> {
    this.status = status;
    log.info("session_status", { ...this.fields, status, reason });
    await this.report({ status, ...(reason && { reason }), ...(message && { message: statusMessage(message) }) });
  }

  private async report(event: StatusEvent): Promise<void> {
    try {
      const { leave } = await this.backend.reportStatus(event);
      if (!leave || !this.isActive || this.cancelled) return;
      log.info("session_told_to_leave", this.fields);
      this.cancel();
    } catch (error) {
      log.warn("status_report_failed", { ...this.fields, status: event.status, error: String(error) });
    }
  }
}
