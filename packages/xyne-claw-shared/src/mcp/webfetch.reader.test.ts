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
  const stops = Array.from({ length: 9 }, () => new AbortController());
  const answers: Array<string | undefined> = Array<string | undefined>(9).fill(undefined);
  const calls = stops.map(async (stop, i) => void (answers[i] = await fetchPage(stop.signal)));
  await Promise.race(calls);
  await vi.waitFor(() => expect(started).toBe(2));
  expect(answers.filter((a) => a !== undefined)).toEqual(["Error: Webfetch failed: too many pages are being read at once, try again in a minute"]);
  // One that waited is read once a reader is done.
  stops[0]!.abort();
  await vi.waitFor(() => expect(started).toBe(3));
  stops.slice(3).forEach((stop) => stop.abort());
  await vi.waitFor(() => expect(answers.filter((a) => a !== undefined).length).toBeGreaterThanOrEqual(7));
  stops.forEach((stop) => stop.abort());
  await Promise.all(calls);
  // Every place is free again.
  setUpReader({});
  expect(await Promise.all([fetchPage(), fetchPage(), fetchPage()])).toEqual(["raw page", "raw page", "raw page"]);
});
