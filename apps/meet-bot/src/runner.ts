import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import type { Config } from "./config.js";
import { log } from "./log.js";

const ASK_TIMEOUT_MS = 60_000;
/** A runner that just had a meeting is back within seconds. */
const TRY_AGAIN_MS = 5_000;
const TRIES = 6;

/** Every runner is in a meeting. */
export class NoRunnerError extends Error {
  override readonly name = "NoRunnerError";
}

/** A borrowed Chrome: this meeting's alone, and gone once returned. */
export interface BorrowedBrowser {
  context: BrowserContext;
  /** Kills Chrome, whatever it is doing: every call still waiting on it fails. */
  giveBack(): void;
}

/** Somewhere to drive a browser, for as long as the loan's connection stays open. */
export interface Loan {
  url: string;
  end(): void;
}

/**
 * Borrows a browser from any free runner (apps/meet-bot-runner). Chrome runs there and not here:
 * it loads Google's pages, and this process can sign in as the bot. `relay` is the address of the
 * Meet relay that hears the meeting, Chrome's only way out; null only with a local runner.
 */
export async function borrowBrowser(
  config: Pick<Config, "runnerUrl">,
  sessionId: string,
  relay: string | null,
): Promise<BorrowedBrowser> {
  const loan = await borrow(config.runnerUrl, { sessionId, relay });
  let browser: Browser | null = null;
  try {
    browser = await chromium.connect(loan.url, { timeout: 30_000 });
    const context = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 720 } });
    return { context, giveBack: loan.end };
  } catch (error) {
    loan.end();
    throw error;
  }
}

/** Asks the runners in turn, in no fixed order, until one lends its browser. */
export async function borrow(
  runnerUrl: string,
  request: { sessionId: string; relay: string | null },
  wait = TRY_AGAIN_MS,
): Promise<Loan> {
  for (let attempt = 1; ; attempt++) {
    for (const base of await runners(runnerUrl)) {
      const loan = await ask(base, request);
      if (loan) return loan;
    }
    if (attempt >= TRIES) throw new NoRunnerError("Every browser is in a meeting");
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** Every free runner: the headless Service's name has the address of each one that is ready. */
async function runners(runnerUrl: string): Promise<URL[]> {
  const url = new URL(runnerUrl);
  if (isIP(url.hostname.replace(/^\[|\]$/g, ""))) return [url];
  const found = await lookup(url.hostname, { all: true }).catch(() => []);
  return found
    .map(({ address, family }) => {
      const one = new URL(url);
      one.hostname = family === 6 ? `[${address}]` : address;
      return { one, order: Math.random() };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ one }) => one);
}

async function ask(base: URL, request: { sessionId: string; relay: string | null }): Promise<Loan | null> {
  const connection = new AbortController();
  const timer = setTimeout(() => connection.abort(), ASK_TIMEOUT_MS);
  try {
    const response = await fetch(new URL("/browser", base), {
      method: "POST",
      body: JSON.stringify(request),
      redirect: "error",
      signal: connection.signal,
    });
    if (!response.ok || !response.body) {
      log.info("runner_refused", { sessionId: request.sessionId, status: response.status });
      connection.abort();
      return null;
    }
    const answer = response.body.getReader();
    const { port, path } = (await firstLine(answer)) as { port?: unknown; path?: unknown };
    if (!Number.isInteger(port) || typeof path !== "string" || !/^\/[0-9a-f]{64}$/.test(path)) throw new Error("not a loan");
    // Reads on, so that the runner's signs of life don't pile up; ends with the loan.
    void (async () => {
      while (!(await answer.read()).done);
    })().catch(() => undefined);
    return { url: `ws://${base.hostname}:${port as number}${path}`, end: () => connection.abort() };
  } catch (error) {
    log.warn("runner_unavailable", { sessionId: request.sessionId, error: String(error) });
    connection.abort();
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function firstLine(answer: ReadableStreamDefaultReader<Uint8Array>): Promise<unknown> {
  let text = "";
  const decoder = new TextDecoder();
  while (!text.includes("\n")) {
    const { value, done } = await answer.read();
    if (done || text.length > 1_000) throw new Error("not a loan");
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text.slice(0, text.indexOf("\n")));
}
