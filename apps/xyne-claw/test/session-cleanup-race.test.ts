/** Cleanup and unlocked restores must not lose a turn another pod, or a run on this one, has written. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "claw-cleanup-"));
process.env["XYNE_CLAW_DATA_DIR"] = root;
process.env["GCS_BUCKET_NAME"] = "test-bucket";
process.env["SESSION_ARCHIVE_RETRY_BACKOFF_MS"] = "0";
const s = vi.hoisted(() => ({
  objects: new Map<string, { data: Buffer; updated: Date }>(),
  listFails: false,
  onUpload: undefined as (() => Promise<void> | void) | undefined,
  onDownload: undefined as (() => Promise<void> | void) | undefined,
}));
vi.mock("@xyne/storage", async (original) => ({
  ...(await original<object>()),
  createStorageService: () => ({
    listFiles: async (prefix: string) => {
      if (s.listFails) throw new Error("socket hang up");
      return [...s.objects].filter(([k]) => k.startsWith(prefix)).map(([name, o]) => ({ name, size: o.data.length, updated: o.updated }));
    },
    uploadStreamToPath: async (stream: Readable, o: { path: string }) => {
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      s.objects.set(o.path, { data: Buffer.concat(chunks), updated: new Date() });
      await s.onUpload?.();
    },
    createReadStream: async (name: string) => {
      const { data } = s.objects.get(name)!; // what it was when the download began
      await s.onDownload?.();
      return Readable.from([data]);
    },
  }),
}));
const store = await import("../src/session-store.js");

const HOUR = 3600_000;
const T = "2026-01-01_abc.jsonl.enc";
const local = (id: string, file = T) => {
  const at = path.join(store.sessionDir(id), file);
  return existsSync(at) ? readFileSync(at, "utf8") : null;
};
const saved = (id: string, file = T) => s.objects.get(`claw-sessions/${id}/${file}`)?.data.toString() ?? null;
const write = (id: string, text: string, ago = 0, file = T) => {
  const dir = store.sessionDir(id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, file), text);
  const when = new Date(Date.now() - ago);
  utimesSync(path.join(dir, file), when, when);
  utimesSync(dir, when, when);
};
const archive = (id: string, text: string, ago: number, file = T) =>
  s.objects.set(`claw-sessions/${id}/${file}`, { data: Buffer.from(text), updated: new Date(Date.now() - ago) });

beforeEach(() => {
  rmSync(path.dirname(store.sessionDir("x")), { recursive: true, force: true });
  s.objects.clear();
  s.listFails = false;
  s.onUpload = s.onDownload = undefined;
});

describe("cleanup", () => {
  it("doesn't save an old copy over a turn another pod saved since", async () => {
    write("conv-old", "turn 1", 48 * HOUR);
    archive("conv-old", "turn 1 + 2", HOUR);
    await store.cleanupSessions();
    expect(saved("conv-old")).toBe("turn 1 + 2");
    expect(existsSync(store.sessionDir("conv-old"))).toBe(false);
  });

  it("still saves what the archive lacks, file by file", async () => {
    write("conv-part", "a.json newer in the archive", 48 * HOUR, "a.json");
    write("conv-part", "turn 1 + 2", 47 * HOUR);
    archive("conv-part", "from another pod", HOUR, "a.json");
    archive("conv-part", "turn 1", 49 * HOUR);
    await store.cleanupSessions();
    expect(saved("conv-part")).toBe("turn 1 + 2");
    expect(saved("conv-part", "a.json")).toBe("from another pod");
    expect(existsSync(store.sessionDir("conv-part"))).toBe(false);
  });

  it("keeps the local copy when it can't see what the archive holds", async () => {
    write("conv-blind", "turn 1", 48 * HOUR);
    s.listFails = true;
    await store.cleanupSessions();
    expect(local("conv-blind")).toBe("turn 1");
    expect(s.objects.size).toBe(0);
  });

  it("leaves a session a run started on during the upload", async () => {
    write("conv-live", "turn 1", 48 * HOUR);
    s.onUpload = () => {
      store.markSessionActive("conv-live");
      write("conv-live", "turn 1 + 2");
    };
    await store.cleanupSessions();
    store.markSessionIdle("conv-live");
    expect(local("conv-live")).toBe("turn 1 + 2");
  });

  it("leaves nothing behind", async () => {
    write("conv-done", "turn 1", 48 * HOUR);
    await store.cleanupSessions();
    expect(saved("conv-done")).toBe("turn 1");
    expect(readdirSync(path.dirname(store.sessionDir("conv-done"))).filter((n) => n.startsWith("conv-done"))).toEqual([]);
  });
});

describe("a restore without the session's lock", () => {
  it("doesn't replace the session a run has started writing", async () => {
    archive("conv-late", "turn 1", HOUR);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    s.onDownload = () => gate;
    const late = store.restoreSessionFromArchive("conv-late");
    await vi.waitFor(() => expect(readdirSync(path.dirname(store.sessionDir("x"))).some((n) => n.startsWith("conv-late.restore-"))).toBe(true));
    s.onDownload = undefined;
    write("conv-late", "turn 1 + 2"); // the run's own copy, with its new turn
    release();
    expect(await late).toBe(true);
    expect(local("conv-late")).toBe("turn 1 + 2");
    expect(readdirSync(path.dirname(store.sessionDir("x"))).filter((n) => n.startsWith("conv-late"))).toEqual(["conv-late"]);
  });

  it("doesn't get in the way of a run's restore of a newer archive", async () => {
    archive("conv-both", "turn 1", HOUR);
    s.onDownload = async () => {
      // An older unlocked download lands first; the run still ends up with the archive it asked for.
      s.onDownload = undefined;
      write("conv-both", "older copy", 2 * HOUR);
    };
    expect(await store.ensureFreshSession("conv-both")).toBe("restored-missing");
    expect(local("conv-both")).toBe("turn 1");
  });
});
