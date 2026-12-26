/** A brief storage failure fails neither the chat it hits nor the ones after it. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env["XYNE_CLAW_DATA_DIR"] = mkdtempSync(path.join(tmpdir(), "claw-restore-"));
process.env["GCS_BUCKET_NAME"] = "test-bucket";
process.env["SESSION_RESTORE_RETRY_BACKOFF_MS"] = "0";
const METADATA_DOWN = "request to http://metadata/computeMetadata/v1/instance failed, reason: ECONNREFUSED";
const s = vi.hoisted(() => ({ calls: 0, failures: 0, error: "", gate: undefined as Promise<void> | undefined }));
vi.mock("@xyne/storage", async (original) => ({
  ...(await original<object>()),
  createStorageService: () => ({
    listFiles: async () => {
      s.calls++;
      if (s.gate) return s.gate.then(() => []);
      if (s.failures-- > 0) throw new Error(s.error);
      return [];
    },
    uploadFileV2: async () => void s.calls++,
  }),
}));

let ensureFreshSession: typeof import("../src/session-store.js").ensureFreshSession;
const open = (): Promise<string> =>
  ensureFreshSession(`conv-${Math.random().toString(36).slice(2)}`).catch((err: Error) => err.constructor.name);
const failNext = (failures: number, error: string) => Object.assign(s, { calls: 0, failures, error });

beforeEach(async () => {
  vi.resetModules(); // storage.ts remembers whether storage works
  ({ ensureFreshSession } = await import("../src/session-store.js"));
});

describe("restoring a session", () => {
  it("tries again after a brief failure, of the network or of the credentials", async () => {
    for (const error of ["socket hang up", METADATA_DOWN]) {
      failNext(2, error);
      expect(await open()).toBe("fresh-start");
    }
  });

  it("gives up after three attempts, and the next chat still opens once storage has worked", async () => {
    failNext(0, "");
    expect(await open()).toBe("fresh-start");
    failNext(3, METADATA_DOWN);
    expect(await open()).toBe("SessionRestoreFailedError");
    expect(s.calls).toBe(3);
    expect(await open()).toBe("fresh-start");
  });

  it("a session isn't called deleted, nor missing, while storage is paused", async () => {
    const { deleteSession, sessionExistsAnywhere } = await import("../src/session-store.js");
    failNext(3, METADATA_DOWN);
    await open();
    s.calls = 0;
    await expect(deleteSession("conv-paused")).rejects.toThrow("could not be marked");
    await expect(sessionExistsAnywhere("conv-paused")).rejects.toThrow("can't tell");
    expect(s.calls).toBe(0);
  });

  it("ends a pause as soon as a listing under way comes back", async () => {
    const { gcsSessionUpdatedAt, gcsDirectConfigured } = await import("../src/storage.js");
    failNext(0, "");
    let answer!: () => void;
    s.gate = new Promise<void>((r) => (answer = r));
    const slow = gcsSessionUpdatedAt("conv-slow");
    s.gate = undefined;
    failNext(3, METADATA_DOWN);
    await open();
    expect(gcsDirectConfigured()).toBe(false);
    answer();
    expect(await slow).toBe(0);
    expect(gcsDirectConfigured()).toBe(true);
  });

  it("stops asking when the credentials never worked", async () => {
    failNext(100, METADATA_DOWN);
    expect(await open()).toBe("SessionRestoreFailedError");
    expect(await open()).toBe("SessionRestoreFailedError");
    expect(s.calls).toBe(3);
  });
});
