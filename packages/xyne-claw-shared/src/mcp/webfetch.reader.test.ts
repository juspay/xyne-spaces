import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setUpReader } from "../reader/index.js";

vi.mock("./safe-fetch.js", () => ({
  safeFetch: async () => new Response("<p>raw page</p>", { headers: { "content-type": "text/html" } }),
}));
const { callWebfetchTool } = await import("./webfetch.js");

/** What each reader does, in order; `undefined` waits until it is ended. */
let readers: Array<string | undefined> = [];
let started = 0;
beforeEach(() => {
  started = 0;
  setUpReader({
    sandbox: () => {
      const says = readers[started++];
      return { command: process.execPath, args: ["-e", `process.stdout.write(${JSON.stringify(says ?? "")}); ${says === undefined || says.startsWith("text") ? "setInterval(() => {}, 1000)" : ""}`] };
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  setUpReader({});
});

const fetchPage = async (signal?: AbortSignal) => ((await callWebfetchTool("webfetch", { url: "https://example.com/a" }, signal)).content[0] as { text: string }).text;

it("ends the reader of a page that takes too long, and gives its text", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  readers = ["text 8\nthe text"];
  const call = fetchPage();
  while (started === 0) await new Promise((resolve) => setImmediate(resolve));
  // Its text is out well within this.
  for (const from = performance.now(); performance.now() - from < 1_500; ) await new Promise((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await call).toMatch(/^\[WARNING: this page could not be converted .*\]\n\nthe text$/);
}, 20_000);

it("says so when nothing of a page could be read, without its HTML", async () => {
  readers = [""];
  expect(await fetchPage()).toBe("Error: Webfetch failed: the page could not be read");
});

it("reads two pages at once, keeps six waiting and refuses more", async () => {
  readers = [];
  const stop = new AbortController();
  const calls = Array.from({ length: 9 }, () => fetchPage(stop.signal));
  expect(await Promise.race(calls)).toBe("Error: Webfetch failed: too many pages are being read at once, try again in a minute");
  expect(started).toBe(2);
  stop.abort();
  await Promise.all(calls);
  expect(started).toBe(2);
  // Every place is free again.
  setUpReader({});
  expect(await Promise.all([fetchPage(), fetchPage(), fetchPage()])).toEqual(["raw page", "raw page", "raw page"]);
});
