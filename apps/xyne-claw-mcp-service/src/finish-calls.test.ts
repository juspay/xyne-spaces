import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { finishCalls, within } from "./finish-calls.js";

/** A server whose calls wait until `answer` is used; one call is in progress. */
async function busyServer() {
  const calls: ServerResponse[] = [];
  const server = createServer((_req, res) => void calls.push(res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const reply = fetch(url).then((r) => r.text(), () => "cut");
  while (calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  return { server, url, reply, answer: () => calls[0]!.end("done") };
}

it("waits for the call in progress, takes no new one, and doesn't wait for its idle connection", async () => {
  const { server, url, reply, answer } = await busyServer();
  let finished = false;
  const waiting = finishCalls(server, 60_000).then(() => (finished = true));
  await expect(fetch(url)).rejects.toThrow();
  expect(finished).toBe(false);
  answer();
  expect(await reply).toBe("done");
  await waiting;
});

it("waits a limited time for sessions that don't close", async () => {
  await within(new Promise(() => {}), 20);
});

it("gives up on a call that outlasts the grace", async () => {
  const { server, reply } = await busyServer();
  await finishCalls(server, 50);
  server.closeAllConnections();
  expect(await reply).toBe("cut");
});
