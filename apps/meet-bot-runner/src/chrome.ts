import { randomBytes } from "node:crypto";
import { chromium } from "playwright-core";
import type { RunnerConfig } from "./config.js";

/** A running Chrome and where to drive it. */
export interface LentBrowser {
  port: number;
  /** Unguessable: Playwright's server has no other login. */
  path: string;
  onClose(listener: () => void): void;
  kill(): Promise<void>;
}

/**
 * Chrome behind Playwright's server. Headed on purpose: Google sign-in and Meet refuse headless
 * Chrome (the image has a virtual screen). Its one way out is `relay`, the address of the relay
 * that hears the meeting: as its proxy for Google's pages, and directly for the media. Playwright
 * has Chrome send even loopback and link-local addresses to the proxy, which refuses them.
 */
export async function launchChrome(config: RunnerConfig, relay: string | null): Promise<LentBrowser> {
  const path = `/${randomBytes(32).toString("hex")}`;
  const host = relay?.includes(":") ? `[${relay}]` : relay;
  const server = await chromium.launchServer({
    host: config.host,
    port: config.browserPort,
    wsPath: path,
    headless: false,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--disable-blink-features=AutomationControlled",
      "--lang=en-US",
      ...(config.muteAudio ? ["--mute-audio"] : []),
    ],
    ignoreDefaultArgs: ["--enable-automation"],
    // Playwright passes --no-sandbox unless told otherwise.
    chromiumSandbox: config.chromeSandbox,
    ...(config.chromePath ? { executablePath: config.chromePath } : { channel: "chrome" }),
    ...(host && { proxy: { server: `http://${host}:${config.relayPort}`, bypass: host } }),
  });
  return {
    port: config.browserPort,
    path,
    onClose: (listener) => void server.on("close", listener),
    kill: () => server.kill(),
  };
}
