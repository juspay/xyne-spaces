import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { afterEach, expect, it, vi } from "vitest";
import { ReaderBusyError, setUpReader } from "../reader/index.js";
import { givePlaces, placesFromService } from "./file-places.js";

afterEach(() => {
  vi.useRealTimers();
  setUpReader({});
});

/** One server's session with the service: how it takes a place, and how the service ends it. */
async function session(person: string) {
  const server = new Server({ name: "s", version: "1" }, { capabilities: { tools: {} } });
  const client = new Client({ name: "c", version: "1" });
  const { close } = givePlaces(client, person);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { take: placesFromService(server), close };
}
const settled = (p: Promise<unknown>) => Promise.race([p.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), 50))]);

it("servers share the service's places, one per person", async () => {
  setUpReader({ filesAtOnce: 2 });
  const [a, sameA, b] = [await session("a"), await session("a"), await session("b")];
  const release = await a.take();
  const waits = sameA.take();
  expect(await settled(waits)).toBe(false);
  await b.take();
  release();
  await waits;
});

it("a session that ends, and one that never answers, gives its place back", async () => {
  setUpReader({ filesAtOnce: 1 });
  const [a, b, c] = [await session("a"), await session("b"), await session("c")];
  await a.take();
  const next = b.take();
  a.close();
  await next;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  b.close();
  await c.take();
  // c never says it is done.
  await vi.advanceTimersByTimeAsync(20_000);
  const d = await session("d");
  const last = d.take();
  await vi.advanceTimersByTimeAsync(25_000);
  await last;
});

it("two calls of one session wait for each other", async () => {
  setUpReader({ filesAtOnce: 2 });
  const { take } = await session("a");
  const release = await take();
  const next = take();
  expect(await settled(next)).toBe(false);
  release();
  await next;
});

it("a cancelled call stops waiting and takes no place", async () => {
  setUpReader({ filesAtOnce: 1 });
  const [a, b, c] = [await session("a"), await session("b"), await session("c")];
  const release = await a.take();
  const stop = new AbortController();
  const stopped = b.take(stop.signal);
  stop.abort();
  await expect(stopped).rejects.toThrow();
  release();
  await c.take();
});

it("says it is busy when no place comes free", async () => {
  setUpReader({ filesAtOnce: 1 });
  const [a, b] = [await session("a"), await session("b")];
  await a.take();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const waits = b.take().catch((err: unknown) => err);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await waits).toBeInstanceOf(ReaderBusyError);
});
