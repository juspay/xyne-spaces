import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { LentBrowser } from "./chrome.js";
import type { RunnerConfig } from "./config.js";
import { log } from "./log.js";

const MAX_BODY_BYTES = 1024;
/** Keeps the loan's connection from being taken for an idle one by anything between the two. */
const STILL_HERE_MS = 20_000;

/**
 * Lends one browser, once:
 *   GET  /live      the process runs
 *   GET  /ready     200 while the browser can be borrowed, else 503
 *   POST /browser   { sessionId, relay } → 200 and { port, path }, and the answer stays open
 *
 * The open answer is the loan: when the borrower closes it, or is gone, or the time is up, Chrome is
 * killed and the runner ends (`done`), so that no meeting ever gets a browser another one used.
 */
export function createRunner(
  config: Pick<RunnerConfig, "allowDirect" | "maxLeaseMs">,
  launch: (relay: string | null) => Promise<LentBrowser>,
  done: (reason: string) => void,
): Server {
  let lent = false;

  async function lend(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const request = await readRequest(req);
    if (!request || (!request.relay && !config.allowDirect)) return answer(res, 400, "a relay's address is required");
    if (lent) return answer(res, 409, "already lent");
    lent = true;
    const { sessionId, relay } = request;
    log.info("browser_lent", { sessionId });

    let browser: LentBrowser | null = null;
    let over = false;
    const end = (reason: string) => {
      if (over) return;
      over = true;
      clearTimeout(limit);
      clearInterval(stillHere);
      res.end();
      log.info("browser_returned", { sessionId, reason });
      void Promise.resolve(browser?.kill())
        .catch(() => undefined)
        .then(() => done(reason));
    };
    const limit = setTimeout(() => end("time_up"), config.maxLeaseMs);
    const stillHere = setInterval(() => browser && res.write("\n"), STILL_HERE_MS);
    res.on("close", () => end("returned"));
    try {
      browser = await launch(relay);
    } catch (error) {
      log.error("browser_launch_failed", { sessionId, error: error instanceof Error ? error.message.slice(0, 2_000) : String(error) });
      if (!res.headersSent) answer(res, 500, "Chrome did not start");
      return end("launch_failed");
    }
    // The borrower may have gone while Chrome was starting.
    if (over) return void browser.kill().catch(() => undefined);
    browser.onClose(() => end("chrome_closed"));
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    res.write(`${JSON.stringify({ port: browser.port, path: browser.path })}\n`);
  }

  return createServer((req, res) => {
    const route = `${req.method} ${req.url}`;
    if (route === "GET /live") return answer(res, 200, "ok");
    if (route === "GET /ready") return answer(res, lent ? 503 : 200, lent ? "lent" : "ready");
    if (route !== "POST /browser") return answer(res, 404, "not found");
    lend(req, res).catch(() => (res.headersSent ? res.destroy() : answer(res, 400, "bad request")));
  });
}

function answer(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(status === 200 ? { status: message } : { error: message }));
}

async function readRequest(req: IncomingMessage): Promise<{ sessionId: string; relay: string | null } | null> {
  let body = "";
  for await (const chunk of req) {
    body += (chunk as Buffer).toString("utf8");
    if (body.length > MAX_BODY_BYTES) return null;
  }
  const { sessionId, relay = null } = JSON.parse(body) as { sessionId?: unknown; relay?: unknown };
  if (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return null;
  // An address, never a name: it goes into Chrome's proxy settings.
  if (relay !== null && (typeof relay !== "string" || !isIP(relay))) return null;
  return { sessionId, relay };
}
