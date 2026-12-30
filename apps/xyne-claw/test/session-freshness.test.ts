import { describe, it, expect, beforeEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Point the session store at a temp dataDir BEFORE importing it (config.ts
// reads env at module load).
const dataDir = mkdtempSync(path.join(tmpdir(), "claw-freshness-"));
process.env["XYNE_CLAW_DATA_DIR"] = dataDir;

// Object storage: reachable and empty ("missing"), or not reachable (null).
const storage = vi.hoisted(() => ({ reachable: true, clearedAt: 0 as number | null, marked: true, archive: "deleted" }));
vi.mock("../src/storage.js", async (original) => ({
  ...(await original<typeof import("../src/storage.js")>()),
  gcsSessionUpdatedAt: vi.fn(async () => (storage.reachable ? 0 : null)),
  gcsRestoreSessionToDisk: vi.fn(async () => (storage.reachable ? "missing" : null)),
  gcsListSessionObjects: vi.fn(async () => (storage.reachable ? [] : null)),
  gcsSessionClearedAt: vi.fn(async () => storage.clearedAt),
  gcsMarkSessionCleared: vi.fn(async () => storage.marked),
  gcsDeleteSession: vi.fn(async () => storage.archive),
  gcsDeleteDebugRuns: vi.fn(async () => 0),
  gcsDeleteDebugIndex: vi.fn(async () => 0),
}));

const { deleteSession, ensureFreshSession, SessionRestoreFailedError, sessionDir } = await import("../src/session-store.js");

// The decisions that need a real archive (restored-stale etc.) are verified in prod via the
// `[session-store] freshness` log line during chaos testing.

function writeSessionFile(conversationId: string, rel: string, content: string): void {
  const dir = sessionDir(conversationId);
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), content);
}

describe("ensureFreshSession", () => {
  beforeEach(() => {
    Object.assign(storage, { reachable: true, clearedAt: 0, marked: true, archive: "deleted" });
  });

  it("starts fresh when the session was cleared after the local copy was written, and only then", async () => {
    const id = `conv-cleared-${Math.random().toString(36).slice(2)}`;
    writeSessionFile(id, "session.jsonl", '{"turn":1}\n');
    storage.clearedAt = Date.now() - 60_000;
    expect(await ensureFreshSession(id)).toBe("local-fresh");
    storage.clearedAt = null; // storage answers, but can't say that
    await expect(ensureFreshSession(id)).rejects.toBeInstanceOf(SessionRestoreFailedError);
    expect(existsSync(sessionDir(id))).toBe(true);
    storage.clearedAt = Date.now() + 60_000;
    expect(await ensureFreshSession(id)).toBe("fresh-start");
    expect(existsSync(sessionDir(id))).toBe(false);
  });

  it("deleting a session fails when its archive or the cleared mark does", async () => {
    const id = `conv-delete-${Math.random().toString(36).slice(2)}`;
    await expect(deleteSession(id)).resolves.toBeUndefined();
    storage.archive = "failed";
    await expect(deleteSession(id)).rejects.toThrow("not fully deleted");
    Object.assign(storage, { archive: "deleted", marked: false });
    await expect(deleteSession(id)).rejects.toThrow("could not be marked");
    // Without storage there is only the local copy.
    Object.assign(storage, { archive: "disabled", marked: true });
    writeSessionFile(id, "session.jsonl", "{}");
    await expect(deleteSession(id)).resolves.toBeUndefined();
    expect(existsSync(sessionDir(id))).toBe(false);
  });

  it("returns fresh-start when no local dir and no archive", async () => {
    expect(await ensureFreshSession(`conv-${Math.random().toString(36).slice(2)}`)).toBe("fresh-start");
  });

  it("treats an EMPTY local dir as missing (fresh-start), not as a resumable session", async () => {
    const id = `conv-empty-${Math.random().toString(36).slice(2)}`;
    mkdirSync(sessionDir(id), { recursive: true });
    expect(await ensureFreshSession(id)).toBe("fresh-start");
    // The empty dir must be gone so SessionManager starts a genuinely new session.
    expect(existsSync(sessionDir(id))).toBe(false);
  });

  it("refuses to start when storage can't say whether an archive exists, without asking claw-auth", async () => {
    storage.reachable = false;
    const fetched = vi.spyOn(globalThis, "fetch");
    await expect(ensureFreshSession(`conv-${Math.random().toString(36).slice(2)}`)).rejects.toBeInstanceOf(SessionRestoreFailedError);
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });

  it("keeps the local copy untouched when GCS freshness is unknown (local-unverified)", async () => {
    storage.reachable = false;
    const id = `conv-local-${Math.random().toString(36).slice(2)}`;
    writeSessionFile(id, "session.jsonl", '{"turn":1}\n');
    expect(await ensureFreshSession(id)).toBe("local-unverified");
    expect(readFileSync(path.join(sessionDir(id), "session.jsonl"), "utf8")).toBe('{"turn":1}\n');
  });
});
