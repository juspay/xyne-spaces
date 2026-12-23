/** A save that fails partway must not make the next turn restore the older copy over the unsaved one. */
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env["XYNE_CLAW_DATA_DIR"] = mkdtempSync(path.join(tmpdir(), "claw-partial-"));
process.env["GCS_BUCKET_NAME"] = "test-bucket";
process.env["SESSION_ARCHIVE_RETRY_BACKOFF_MS"] = "0";
const s = vi.hoisted(() => ({ objects: new Map<string, { data: Buffer; updated: Date }>(), order: [] as string[], fails: "" }));
vi.mock("@xyne/storage", async (original) => ({
  ...(await original<object>()),
  createStorageService: () => ({
    listFiles: async (prefix: string) =>
      [...s.objects].filter(([k]) => k.startsWith(prefix)).map(([name, o]) => ({ name, size: o.data.length, updated: o.updated })),
    uploadStreamToPath: async (stream: Readable, o: { path: string }) => {
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      if (s.fails && o.path.endsWith(s.fails)) {
        await new Promise((r) => setTimeout(r, 20)); // the small files are saved by then
        throw new Error("timeout");
      }
      s.order.push(path.basename(o.path));
      s.objects.set(o.path, { data: Buffer.concat(chunks), updated: new Date() });
    },
  }),
}));
const { ensureFreshSession, flushSessionNow, sessionDir } = await import("../src/session-store.js");

const TRANSCRIPT = "2026-01-01_abc.jsonl.enc";
const write = (id: string, file: string, text: string, secondsAgo = 0) => {
  const at = path.join(sessionDir(id), file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, text);
  const when = new Date(Date.now() - secondsAgo * 1000);
  utimesSync(at, when, when);
};

beforeEach(() => {
  s.objects.clear();
  s.order.length = 0;
  s.fails = "";
});

describe("saving a session", () => {
  it("keeps the unsaved turn when only the transcript failed to upload", async () => {
    write("conv-a", TRANSCRIPT, "turn 1", 60);
    s.objects.set(`claw-sessions/conv-a/${TRANSCRIPT}`, { data: Buffer.from("turn 1"), updated: new Date(Date.now() - 60_000) });
    write("conv-a", TRANSCRIPT, "turn 1 + 2", 30);
    write("conv-a", "a-small.json", "{}", 30);
    s.fails = TRANSCRIPT;
    expect(await flushSessionNow("conv-a")).toBe(false);
    expect(await ensureFreshSession("conv-a")).toBe("local-fresh");
    expect(readFileSync(path.join(sessionDir("conv-a"), TRANSCRIPT), "utf8")).toBe("turn 1 + 2");
  });

  it("uploads the transcript a resume opens first, then everything else", async () => {
    write("conv-b", "2025-01-01_old.jsonl.enc", "older", 30);
    write("conv-b", TRANSCRIPT, "current", 10);
    write("conv-b", "a-small.json", "{}");
    write("conv-b", "sub/child.jsonl.enc", "child");
    expect(await flushSessionNow("conv-b")).toBe(true);
    expect(s.order[0]).toBe(TRANSCRIPT);
    expect(s.order).toHaveLength(4);
  });
});
