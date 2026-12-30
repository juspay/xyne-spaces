import express from "express";
import type { AddressInfo } from "node:net";
import { PassThrough, Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
vi.mock("@xyne/storage", () => ({ createStorageService: () => ({ createReadStream: read }), setStorageLogger: () => {} }));
vi.mock("../config.js", () => ({ CONFIG: { storageProvider: "gcs", gcsBucketName: "b", isProduction: true } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
const { sendStoredFile } = await import("./send-stored-file.js");

let type = "text/plain";
const app = express().get("/", (_req, res) => {
  res.set({ "Content-Type": type, "Content-Length": "5", "Cache-Control": "private, max-age=3600" });
  sendStoredFile(res, "path");
});
let server: ReturnType<typeof app.listen>;
let url = "";
const uncaught = vi.fn();
beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  process.on("uncaughtException", uncaught);
});
afterAll(() => { process.off("uncaughtException", uncaught); server.close(); });
beforeEach(() => { read.mockReset(); type = "text/plain"; });

it("answers 500 for a file that can't be read", async () => {
  read.mockRejectedValue(new Error("No such object"));
  const res = await fetch(url);
  expect(res.status).toBe(500);
  expect(res.headers.get("cache-control")).toBeNull();
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(uncaught).not.toHaveBeenCalled();
});

it("ends the answer when reading fails half way", async () => {
  read.mockResolvedValue(Readable.from((async function* () { yield Buffer.from("he"); await new Promise((r) => setTimeout(r, 50)); throw new Error("reset"); })()));
  await expect(fetch(url).then((r) => r.text())).rejects.toThrow();
  expect(uncaught).not.toHaveBeenCalled();
});

it("sends the file, with scripts off in a document", async () => {
  type = "text/html";
  read.mockResolvedValue(Readable.from([Buffer.from("hello")]));
  const res = await fetch(url);
  expect(await res.text()).toBe("hello");
  expect(res.headers.get("content-security-policy")).toBe("sandbox allow-same-origin");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
});

it("reads the rest away when the client leaves", async () => {
  const source = new PassThrough();
  source.write("he");
  read.mockResolvedValue(source);
  const leave = new AbortController();
  await fetch(url, { signal: leave.signal });
  leave.abort();
  // More than the streams between them hold: only a reader takes it all.
  source.end(Buffer.alloc(1024 * 1024));
  await vi.waitFor(() => expect(source.readableEnded).toBe(true));
});
