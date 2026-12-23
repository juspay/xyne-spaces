import type { BrowserContext, Page } from "playwright";
import type { EndReason } from "./meetPage.js";

/**
 * How a meeting's audio gets to its transcript: through the gateway's Meet relay (relayMedia.ts), or
 * captured here and published to the call's LiveKit room (livekitMedia.ts).
 */
export interface MeetingMedia {
  /** Before the browser opens. Returns the hosts Chrome is to reach without its proxy. */
  prepare(): Promise<string[]>;
  /** Before any page opens. */
  install(context: BrowserContext): Promise<void>;
  /** Once the bot is in the meeting. */
  start(page: Page): Promise<void>;
  /** Why the meeting can no longer be transcribed, or null while it can. */
  readonly lost: EndReason | null;
  /** What was heard since the last call, for the logs: numbers only. */
  stats(): Record<string, unknown>;
  close(): Promise<void>;
}
