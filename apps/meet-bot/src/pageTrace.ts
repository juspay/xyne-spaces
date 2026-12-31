import type { BrowserContext, Page, Request, Response } from "playwright-core";
import { log } from "./log.js";

/**
 * A URL as it may be logged: scheme, host and path only. Query strings and fragments
 * carry SAML messages, sign-in state and Google's tokens, so they never are; the Google
 * SSO profile's id in a /samlrp/ path is masked too.
 */
export function safeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "about:" || parsed.protocol === "data:" || parsed.protocol === "blob:") return parsed.protocol;
    const path = parsed.pathname.replace(/\/samlrp\/[^/]+/, "/samlrp/…");
    return `${parsed.protocol}//${parsed.host}${path}`.slice(0, 200);
  } catch {
    return "(unparseable url)";
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** The last page load that failed in a page, for error messages (see `tracePage`). */
export interface NavigationFailure {
  url: string;
  error: string;
}

export interface PageTrace {
  /** The last failed load of the main frame, if any. */
  lastFailure(): NavigationFailure | null;
}

/**
 * Logs where a page goes, so a session's path through Google sign-in and Meet can be
 * followed in the logs: every main-frame navigation, every page load that fails (with
 * Chrome's error, e.g. net::ERR_NAME_NOT_RESOLVED) or gets an HTTP error, each host whose
 * other requests fail (e.g. refused by the proxy), crashes, and popups. URLs go through `safeUrl`; no page content is logged.
 */
export function tracePage(page: Page, fields: Record<string, unknown>): PageTrace {
  let lastFailure: NavigationFailure | null = null;
  const hostsFailed = new Set<string>();
  const isMain = (request: Request) => {
    try {
      return request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      return false;
    }
  };
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) log.info("page_navigated", { ...fields, url: safeUrl(frame.url()) });
  });
  page.on("requestfailed", (request) => {
    if (!request.isNavigationRequest()) {
      // A host the proxy refuses fails all its requests: one line per host and error, no paths.
      const error = request.failure()?.errorText ?? "unknown";
      const host = hostOf(request.url());
      // Chrome cancelling its own requests is normal.
      if (!host || error === "net::ERR_ABORTED" || hostsFailed.has(`${host} ${error}`) || hostsFailed.size >= 30) return;
      hostsFailed.add(`${host} ${error}`);
      log.warn("page_host_failed", { ...fields, host, error });
      return;
    }
    const failure = { url: safeUrl(request.url()), error: request.failure()?.errorText ?? "unknown" };
    const main = isMain(request);
    if (main) lastFailure = failure;
    log.warn("page_load_failed", { ...fields, ...failure, frame: main ? "main" : "sub" });
  });
  page.on("response", (response: Response) => {
    const request = response.request();
    if (response.status() >= 400 && isMain(request)) {
      log.warn("page_http_error", { ...fields, url: safeUrl(response.url()), status: response.status() });
    }
  });
  page.on("crash", () => log.error("page_crashed", fields));
  page.on("popup", (popup) => log.info("page_popup", { ...fields, url: safeUrl(popup.url()) }));
  return { lastFailure: () => lastFailure };
}

/** Logs when the browser behind a context goes away (Chrome crashed or was killed). */
export function traceBrowser(context: BrowserContext, fields: Record<string, unknown>): void {
  context.browser()?.on("disconnected", () => log.warn("browser_disconnected", fields));
}
