import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { createRunner } from "../src/server.js";

let server: Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

async function runner(over: { allowDirect?: boolean; maxLeaseMs?: number; launch?: () => Promise<never> } = {}) {
  const kill = vi.fn(async () => undefined);
  let closed = () => {};
  const launch = vi.fn(over.launch ?? (async (_relay: string | null) => ({ port: 3012, path: "/secret", onClose: (l: () => void) => void (closed = l), kill })));
  const done = vi.fn();
  server = createRunner({ allowDirect: false, maxLeaseMs: 60_000, ...over }, launch, done);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const borrow = (body: unknown, signal?: AbortSignal) =>
    fetch(`${base}/browser`, { method: "POST", body: JSON.stringify(body), ...(signal && { signal }) });
  return { base, borrow, launch, kill, done, chromeCloses: () => closed() };
}

const LOAN = { sessionId: "s-1", relay: "10.1.2.3" };

describe("the runner", () => {
  it("lends its browser once, through the relay it was told", async () => {
    const { base, borrow, launch } = await runner();
    expect((await fetch(`${base}/ready`)).status).toBe(200);
    const loan = await borrow(LOAN);
    const { value } = await loan.body!.getReader().read();
    expect(JSON.parse(new TextDecoder().decode(value))).toEqual({ port: 3012, path: "/secret" });
    expect(launch).toHaveBeenCalledWith("10.1.2.3");
    expect((await fetch(`${base}/ready`)).status).toBe(503);
    expect((await borrow(LOAN)).status).toBe(409);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("kills Chrome and ends when the borrower is gone", async () => {
    const { borrow, kill, done } = await runner();
    const borrower = new AbortController();
    await borrow(LOAN, borrower.signal);
    borrower.abort();
    await vi.waitFor(() => expect(done).toHaveBeenCalledWith("returned"));
    expect(kill).toHaveBeenCalledTimes(1);
  });

  it("ends when Chrome does, when the time is up and when Chrome won't start", async () => {
    const crash = await runner();
    await crash.borrow(LOAN);
    crash.chromeCloses();
    await vi.waitFor(() => expect(crash.done).toHaveBeenCalledWith("chrome_closed"));

    const late = await runner({ maxLeaseMs: 20 });
    await late.borrow(LOAN);
    await vi.waitFor(() => expect(late.done).toHaveBeenCalledWith("time_up"));
    expect(late.kill).toHaveBeenCalledTimes(1);

    const broken = await runner({ launch: async () => Promise.reject(new Error("no display")) });
    expect((await broken.borrow(LOAN)).status).toBe(500);
    await vi.waitFor(() => expect(broken.done).toHaveBeenCalled());
  });

  it("refuses anything but a session and a relay's address", async () => {
    const { base, borrow, launch } = await runner();
    for (const body of [{}, { sessionId: "s-1" }, { ...LOAN, relay: "evil.example" }, { ...LOAN, relay: "10.0.0.1:80" }, { ...LOAN, sessionId: "../x" }]) {
      expect((await borrow(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await fetch(`${base}/browser`, { method: "POST", body: "not json" })).status).toBe(400);
    expect((await fetch(`${base}//`)).status).toBe(404);
    expect(launch).not.toHaveBeenCalled();
  });
});

describe("its settings", () => {
  it("knows on from off, and refuses a word it doesn't know", () => {
    expect(loadConfig({}).chromeSandbox).toBe(true);
    expect(loadConfig({ CHROME_SANDBOX: "on" }).chromeSandbox).toBe(true);
    expect(loadConfig({ CHROME_SANDBOX: "off" }).chromeSandbox).toBe(false);
    expect(() => loadConfig({ CHROME_SANDBOX: "enabled" })).toThrow("CHROME_SANDBOX");
  });

  it("keeps the sandbox and the relay in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", CHROME_SANDBOX: "false" })).toThrow("local runs");
    expect(() => loadConfig({ NODE_ENV: "production", ALLOW_DIRECT: "true" })).toThrow("local runs");
  });
});
