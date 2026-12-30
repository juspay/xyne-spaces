import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { borrow, NoRunnerError } from "../src/runner.js";

const PATH = `/${"a".repeat(64)}`;
const request = { sessionId: "s-1", relay: "10.0.0.7" };
let server: Server;
let returned = false;
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

async function runner(answers: { status: number; line?: string }[]): Promise<string> {
  returned = false;
  server = createServer((req, res) => {
    const { status, line = "" } = answers.length > 1 ? answers.shift()! : answers[0]!;
    req.resume();
    res.writeHead(status);
    if (status !== 200) return void res.end();
    res.on("close", () => (returned = true));
    res.write(`${line}\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("borrowing a browser", () => {
  it("waits for a free runner, and holds on to the loan until it is ended", async () => {
    const url = await runner([{ status: 409 }, { status: 200, line: JSON.stringify({ port: 3012, path: PATH }) }]);
    const loan = await borrow(url, request, 1);
    expect(loan.url).toBe(`ws://127.0.0.1:3012${PATH}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(returned).toBe(false);
    loan.end();
    await expect.poll(() => returned).toBe(true);
  });

  it("gives up when every runner stays busy, or answers something else", async () => {
    await expect(borrow(await runner([{ status: 409 }]), request, 1)).rejects.toBeInstanceOf(NoRunnerError);
    server.close();
    const url = await runner([{ status: 200, line: JSON.stringify({ port: 3012, path: "/x@evil.example" }) }]);
    await expect(borrow(url, request, 1)).rejects.toBeInstanceOf(NoRunnerError);
  });
});

it("speaks the same Playwright version as the runner", () => {
  const version = (app: string) =>
    (JSON.parse(readFileSync(new URL(`../../${app}/package.json`, import.meta.url), "utf8")) as { dependencies: Record<string, string> })
      .dependencies["playwright-core"];
  expect(version("meet-bot-runner")).toBe(version("meet-bot"));
});
