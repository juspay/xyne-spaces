import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "playwright";
import { log } from "./log.js";
import { watchPeople, type EndReason } from "./meetPage.js";
import type { MeetingMedia } from "./meetingMedia.js";
import type { SessionBackend } from "./session.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const RELAY_SOURCE = readFileSync(path.join(here, "inpage", "meet-relay.js"), "utf8");
const ANSWER_WITHIN_MS = 10_000;

/** What Chrome needs to go through the relay. */
interface RelayAccess {
  /** `turn:<the gateway pod's address>:<port>?transport=tcp` */
  url: string;
  username: string;
  credential: string;
  /** The certificate Meet and Chrome each see in place of the other's. */
  fingerprint: string;
}

/**
 * The gateway hears the meeting in Chrome's place, so none of its audio is ever here: Chrome gets a
 * fixed tone while someone talks (Meet's talking animation needs a sound) and no video. The bot passes on what only Meet's page knows: how the media connection is
 * set up (inpage/meet-relay.js) and who is speaking. One WebSocket to the gateway stands for the
 * meeting: closing it ends the meeting there, and losing it ends it here.
 */
export class RelayMedia implements MeetingMedia {
  private socket: WebSocket | null = null;
  private access: RelayAccess | null = null;
  private closing = false;
  private heard = { total: 0, reported: 0 };

  constructor(
    private readonly sessionId: string,
    private readonly backend: Pick<SessionBackend, "meetTicket">,
    private readonly relayUrl: string,
  ) {}

  /** Chrome would take the relay's address through its proxy too, so that one goes direct. */
  async prepare(): Promise<string[]> {
    const ticket = await this.backend.meetTicket();
    const socket = new WebSocket(this.relayUrl);
    this.socket = socket;
    this.access = await new Promise<RelayAccess>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The gateway did not answer")), ANSWER_WITHIN_MS);
      socket.addEventListener("open", () => this.send({ ticket }));
      socket.addEventListener("message", ({ data }) => resolve(JSON.parse(String(data)) as RelayAccess), { once: true });
      socket.addEventListener("close", () => reject(new Error("The gateway refused the meeting")));
      socket.addEventListener("close", () => clearTimeout(timer));
      socket.addEventListener("message", () => clearTimeout(timer), { once: true });
    });
    socket.addEventListener("message", ({ data }) => {
      this.heard.total = (JSON.parse(String(data)) as { audioPackets: number }).audioPackets;
    });
    socket.addEventListener("close", ({ code }) => {
      if (!this.closing) log.warn("relay_lost", { sessionId: this.sessionId, code });
    });
    log.info("relay_ready", { sessionId: this.sessionId });
    return [relayHost(this.access.url)];
  }

  async install(context: BrowserContext): Promise<void> {
    // Only the page itself may say how it is connected, not the frames in it.
    await context.exposeBinding("__xyneRelaySignal", ({ page, frame }, signal: unknown) => {
      if (frame === page.mainFrame()) this.send({ signal });
    });
    await context.addInitScript({ content: `window.__xyneRelay = ${JSON.stringify(this.access)};\n${RELAY_SOURCE}` });
  }

  async start(page: Page): Promise<void> {
    await watchPeople(page, {
      speaker: (speaker) => this.send({ speaker: speaker && { id: speaker.key, name: speaker.name } }),
      people: (names) => this.send({ people: names }),
    });
  }

  get lost(): EndReason | null {
    return this.socket && this.socket.readyState !== WebSocket.OPEN ? "relay_disconnected" : null;
  }

  /** 0 while people talk means nothing reaches the transcript. The gateway counts every 10 s. */
  stats(): Record<string, unknown> {
    const { total, reported } = this.heard;
    this.heard.reported = total;
    return { relayedPackets: total - reported };
  }

  async close(): Promise<void> {
    this.closing = true;
    this.socket?.close();
  }

  private send(message: unknown): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}

/** The address in a `turn:` URL, as Chrome's proxy bypass list writes it (IPv6 in brackets). */
export function relayHost(turnUrl: string): string {
  return new URL(turnUrl.replace(/^turn:/, "http://")).hostname;
}
