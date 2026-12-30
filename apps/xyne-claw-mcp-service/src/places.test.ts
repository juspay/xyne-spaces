import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Places, PoolBusyError, type Place } from "./places.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const never = new AbortController().signal;

it("gives a freed place to the first start that waits", async () => {
  const places = new Places(1, () => {});
  const first = places.take(never) as Place;
  const order: string[] = [];
  const waits = ["b", "c"].map(async (name) => {
    const place = await places.take(never);
    order.push(name);
    places.free(place);
  });
  places.free(first);
  places.free(first);
  await Promise.all(waits);
  expect(order).toEqual(["b", "c"]);
});

it("asks for one idle server per waiting start, counting those that close already", () => {
  const closeIdle = vi.fn();
  const places = new Places(2, closeIdle);
  const [a] = [places.take(never) as Place, places.take(never)];
  void places.take(never);
  expect(closeIdle).toHaveBeenLastCalledWith(1);
  a.closing = true;
  closeIdle.mockClear();
  places.makeRoom();
  expect(closeIdle).not.toHaveBeenCalled();
});

it("ends a wait after 5 seconds or with its signal, and passes the place on", async () => {
  const places = new Places(1, () => {});
  const first = places.take(never) as Place;
  const late = expect(places.take(never)).rejects.toThrow(PoolBusyError);
  await vi.advanceTimersByTimeAsync(5_000);
  await late;
  const left = new AbortController();
  const gone = expect(places.take(left.signal)).rejects.toThrow("ended");
  const next = places.take(never);
  left.abort();
  await gone;
  places.free(first);
  expect(await next).toEqual({ closing: false });
});

it("frees the place of a process that doesn't exit after the limit, and one without a process at once", async () => {
  const places = new Places(1, () => {});
  const first = places.take(never) as Place;
  places.freeAfterExit(first, "a", 1_000);
  const second = places.take(never) as Place;
  second.process = true;
  places.freeAfterExit(second, "a", 1_000);
  const third = vi.fn();
  void (places.take(never) as Promise<Place>).then(third);
  await vi.advanceTimersByTimeAsync(999);
  expect(third).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(third).toHaveBeenCalledOnce();
});
