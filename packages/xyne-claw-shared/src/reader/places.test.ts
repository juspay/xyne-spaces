import { expect, it, vi } from "vitest";
import { Places, ReaderBusyError } from "./places.js";

const places = (limits: { atOnce?: number; waitMs?: number; maxWaiting?: number } = {}) =>
  new Places({ what: "files", atOnce: 1, waitMs: 1_000, ...limits });

/** Whether a promise has settled by now. */
const settled = (p: Promise<unknown>) => Promise.race([p.then(() => true, () => true), new Promise((r) => setImmediate(() => r(false)))]);

it("a person has one place, and the next person gets the other", async () => {
  const p = places({ atOnce: 2 });
  const release = await p.take("a");
  const second = p.take("a");
  expect(await settled(second)).toBe(false);
  await p.take("b");
  release();
  await second;
});

it("the person served longest ago goes first", async () => {
  const p = places();
  const release = await p.take("a");
  const order: string[] = [];
  const wait = (who: string) => p.take(who).then((r) => (order.push(who), r()));
  const all = [wait("a"), wait("a"), wait("b")];
  release();
  await Promise.all(all);
  expect(order).toEqual(["b", "a", "a"]);
});

it("a place is given back once, however often it is released", async () => {
  const p = places();
  const release = await p.take();
  release();
  release();
  await p.take();
  expect(await settled(p.take())).toBe(false);
});

it("says it is busy when no place comes free in time, or too many wait", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const p = places({ maxWaiting: 1 });
    await p.take("a");
    const waiting = p.take("b");
    await expect(p.take("c")).rejects.toThrow(ReaderBusyError);
    vi.advanceTimersByTime(1_000);
    await expect(waiting).rejects.toThrow("too many files are being read at once, try again in a minute");
  } finally {
    vi.useRealTimers();
  }
});

it("a caller that stops waiting leaves its turn to the next", async () => {
  const p = places();
  const release = await p.take("a");
  const stop = new AbortController();
  const stopped = p.take("b", stop.signal);
  const next = p.take("c");
  stop.abort();
  await expect(stopped).rejects.toThrow();
  release();
  await next;
});
