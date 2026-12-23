import { chromium, type BrowserContext } from "playwright";
import type { Config } from "./config.js";

/**
 * A fresh browser, so every sign-in starts with no saved login. Headed on purpose:
 * Google sign-in and Meet refuse headless Chrome (containers run it on Xvfb).
 * Closing the context closes the browser. `direct` are hosts it reaches without the proxy.
 */
export async function openBrowser(
  config: Pick<Config, "chromePath" | "browserChannel" | "muteAudio" | "browserProxy" | "chromeSandbox">,
  direct: string[] = [],
): Promise<BrowserContext> {
  const { chromePath, browserChannel, muteAudio, browserProxy, chromeSandbox } = config;
  const browser = await chromium.launch({
    headless: false,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--disable-blink-features=AutomationControlled",
      "--lang=en-US",
      ...(muteAudio ? ["--mute-audio"] : []),
    ],
    ignoreDefaultArgs: ["--enable-automation"],
    // Playwright passes --no-sandbox unless told otherwise.
    chromiumSandbox: chromeSandbox,
    ...(chromePath && { executablePath: chromePath }),
    ...(browserChannel && { channel: browserChannel }),
    // Chrome ignores HTTPS_PROXY (BROWSER_PROXY, config.ts); in the cluster that is its only way out.
    ...(browserProxy && { proxy: { ...browserProxy, bypass: [browserProxy.bypass, ...direct].filter(Boolean).join(",") } }),
  });
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1280, height: 720 },
  });
  context.on("close", () => void browser.close().catch(() => undefined));
  return context;
}
