import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
const listen = (server: Server, port: number) => new Promise<number>((resolve) => server.listen(port, "localhost", () => resolve((server.address() as AddressInfo).port)));
const close = (server: Server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });

const first = createServer();
const port = await listen(first, 0);
await close(first);
process.env["XYNE_CLAW_AUTH_URL"] = `http://localhost:${port}`;
const { beginDraining, drained, endDrain, holdDrain } = await import("../src/drain.js");
const { ensureActiveRun, abortRunForOwnershipLoss, finishActiveRun, sendCallback } = await import("../src/routes/run.js");
const { neverConnected } = await import("../src/run-deadline.js");
const { fenceSession, unfenceSession } = await import("../src/run-ownership.js");

const realTimeout = setTimeout;
/** Lets `seconds` pass on the clock, with time for the network in each. */
async function pass(seconds: number): Promise<void> {
  for (let i = 0; i < seconds; i++) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => realTimeout(resolve, 15));
  }
}

let server: Server | undefined;
let bodies: string[] = [];
async function start(answer: RequestListener = (_req, res) => res.end("{}")): Promise<void> {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk)).on("end", () => { bodies.push(body); answer(req, res); });
  });
  await listen(server, port);
}
const send = () => {
  const sent = { done: undefined as boolean | undefined };
  void sendCallback(`http://localhost:${port}/result`, "token", { sessionId: "s1", status: "completed", result: "answer" }).then((ok) => (sent.done = ok));
  return sent;
};

beforeEach(() => { bodies = []; vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); });
afterEach(async () => { vi.useRealTimers(); unfenceSession("s1"); if (server) await close(server); server = undefined; });

it.each([10, 60])("a result reaches claw-auth that is back after %i seconds, once", async (seconds) => {
  const sent = send();
  await pass(seconds);
  expect(sent.done).toBeUndefined();
  await start();
  await pass(8);
  expect(sent.done).toBe(true);
  expect(bodies.map((body) => JSON.parse(body).result)).toEqual(["answer"]);
});

it.each(["no healthy upstream", "upstream connect error or disconnect/reset before headers. reset reason: remote connection failure, transport failure reason: refused"])(
  "waits for a claw-auth the mesh has no connection to (%s)",
  async (text) => {
    await start((_req, res) => res.writeHead(503).end(text));
    const sent = send();
    await pass(30);
    expect(sent.done).toBeUndefined();
    await close(server!);
    await start();
    await pass(8);
    expect(sent.done).toBe(true);
  },
);

it("a 503 for a connection that ended is tried three times", async () => {
  await start((_req, res) => res.writeHead(503).end("upstream connect error or disconnect/reset before headers. reset reason: connection termination"));
  const sent = send();
  await pass(30);
  expect([sent.done, bodies.length]).toEqual([false, 3]);
});

it("gives up after four minutes and the usual attempts, before claw-auth delivers the saved result", async () => {
  const sent = send();
  await pass(230);
  expect(sent.done).toBeUndefined();
  await pass(25);
  expect(sent.done).toBe(false);
}, 20_000);

it("stops once another pod owns the run", async () => {
  const sent = send();
  await pass(2);
  fenceSession("s1");
  await start();
  await pass(8);
  expect([sent.done, bodies]).toEqual([false, []]);
});

it("a connection cut after the request was sent is tried three times", async () => {
  await start((req) => req.socket.destroy());
  const sent = send();
  await pass(30);
  expect([sent.done, bodies.length]).toEqual([false, 3]);
});

it.each([
  ["ECONNREFUSED", "connect", true], ["ENOTFOUND", "getaddrinfo", true], ["EAI_AGAIN", "getaddrinfo", true],
  ["UND_ERR_CONNECT_TIMEOUT", undefined, true], ["ETIMEDOUT", "connect", true],
  ["ETIMEDOUT", "read", false], ["ECONNRESET", "read", false], ["UND_ERR_HEADERS_TIMEOUT", undefined, false], ["UND_ERR_SOCKET", undefined, false],
])("%s (%s): never connected is %s", (code, syscall, expected) => {
  const cause = Object.assign(new Error(code), { code, syscall });
  expect(neverConnected(new TypeError("fetch failed", { cause }))).toBe(expected);
  expect(neverConnected(new TypeError("fetch failed", { cause: Object.assign(new AggregateError([cause, cause]), { code }) }))).toBe(expected);
  expect(neverConnected(new Error(code))).toBe(false);
});

it("goes on with a saved result at the run's time limit, which sends no notice for it", async () => {
  const active = ensureActiveRun("s1", {});
  active.resultSaved = true;
  const sent = send();
  await pass(6);
  abortRunForOwnershipLoss("s1");
  await pass(6);
  await start();
  await pass(8);
  expect([sent.done, bodies.length]).toEqual([true, 1]);
  finishActiveRun("s1", active);
});

it("a drain waits for the runs and for what holds it, and at once when there is nothing", async () => {
  expect(await drained(() => 0, 5_000)).toBe(true);
  let runs = 1;
  let release = (): void => {};
  void holdDrain(() => new Promise<void>((resolve) => (release = resolve)));
  const drain = { ended: undefined as boolean | undefined };
  void drained(() => runs, 60_000).then((ended) => (drain.ended = ended));
  await pass(3);
  runs = 0;
  await pass(3);
  expect(drain.ended).toBeUndefined();
  release();
  await pass(2);
  expect(drain.ended).toBe(true);
});

// Last: a drain can't be undone.
it("waits through a shutdown's drain, then ends within seconds, whether its run is active, stopped or gone", async () => {
  const active = ensureActiveRun("s1", {});
  active.abortController.abort(); // as after an answer given by a tool, or the handoff's time limit
  beginDraining();
  const ofActive = send();
  const ofNone = { done: undefined as boolean | undefined };
  void sendCallback(`http://localhost:${port}/result`, "token", { sessionId: "gone", status: "failed" }).then((ok) => (ofNone.done = ok));
  const drain = { ended: undefined as boolean | undefined };
  void drained(() => 0, 30_000).then((ended) => (drain.ended = ended));
  await pass(28);
  expect([ofActive.done, ofNone.done, drain.ended]).toEqual([undefined, undefined, undefined]);
  await pass(4);
  expect(drain.ended).toBe(false);
  endDrain();
  void drained(() => 0, 30_000).then((ended) => (drain.ended = ended)); // the last tries, as main.ts waits for them
  await pass(14);
  expect([ofActive.done, ofNone.done, drain.ended]).toEqual([false, false, true]);
  finishActiveRun("s1", active);
});
