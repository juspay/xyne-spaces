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
process.env["SESSION_RESTORE_RETRY_BACKOFF_MS"] = "0";
process.env["SESSIONS_PVC_FALLBACK_DIR"] = path.join(root, "mount");
const s = vi.hoisted(() => ({
  objects: new Map<string, { data: Buffer; updated: Date }>(),
  listFails: false,
  markFails: false,
  onMark: undefined as (() => void) | undefined,
  stuck: undefined as string | undefined,
  onUpload: undefined as (() => Promise<void> | void) | undefined,
  onDownload: undefined as (() => Promise<void> | void) | undefined,
  onDelete: undefined as (() => void) | undefined,
  onList: undefined as ((prefix: string) => void) | undefined,
}));
vi.mock("@xyne/storage", async (original) => ({
  ...(await original<object>()),
  createStorageService: () => ({
    listFiles: async (prefix: string) => {
      s.onList?.(prefix);
      if ((s.listFails && prefix.startsWith("claw-sessions/")) || (s.markFails && prefix.startsWith("claw-cleared-sessions/"))) throw new Error("socket hang up");
      return [...s.objects].filter(([k]) => k.startsWith(prefix)).map(([name, o]) => ({ name, size: o.data.length, updated: o.updated }));
    },
    uploadFileV2: async (data: Buffer, o: { path: string }) => (s.onMark?.(), void s.objects.set(o.path, { data, updated: new Date() })),
    // Like the S3 one, it can end without having deleted.
    deleteFile: async (name: string) => (s.onDelete?.(), { deleted: name !== s.stuck && s.objects.delete(name) }),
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
const { newTranscriptPath } = await import("../src/sealed-session.js");

const fork = (from: string, to: string) => store.forkSession(from, to, "transfer-token", "signature", async () => {});

const HOUR = 3600_000;
/** A transcript's name when it was created `ago`. */
const named = (ago: number) => `${new Date(Date.now() - ago).toISOString().replace(/[:.]/g, "-")}_abc.jsonl.enc`;
const T = named(100 * HOUR);
/** One created after everything these tests clear. */
const NEW = named(-HOUR);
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
  s.listFails = s.markFails = false;
  s.stuck = undefined;
  s.onUpload = s.onDownload = s.onDelete = s.onList = s.onMark = undefined;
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

  it("keeps the local copy when it can't see what the archive holds, or whether it was cleared", async () => {
    for (const fails of ["listFails", "markFails"] as const) {
      write("conv-blind", "turn 1", 48 * HOUR);
      s[fails] = true;
      await store.cleanupSessions();
      expect(local("conv-blind")).toBe("turn 1");
      expect(s.objects.size).toBe(0);
      s[fails] = false;
    }
  });

  it("waits for every download before it tries again", async () => {
    archive("conv-pair", "a", HOUR, "a.json");
    archive("conv-pair", "b", HOUR, "b.json");
    let ended = 0;
    let calls = 0;
    s.onDownload = async () => {
      const call = ++calls;
      if (call === 1) throw new Error("socket hang up");
      if (call > 2) expect(ended).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 5));
      ended++;
    };
    expect(await store.ensureFreshSession("conv-pair")).toBe("restored-missing");
    expect(calls).toBe(4);
    expect(readdirSync(path.dirname(store.sessionDir("x"))).filter((n) => n.startsWith("conv-pair"))).toEqual(["conv-pair"]);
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

  it("saves a transcript that grew during its checkpoint, while a run here holds it", async () => {
    write("conv-grew", "turn 1 + 2", 10_000);
    archive("conv-grew", "turn 1", 0); // its upload ended after turn 2 was written
    store.markSessionActive("conv-grew");
    await store.flushAllActiveSessions(10_000);
    store.markSessionIdle("conv-grew");
    expect(saved("conv-grew")).toBe("turn 1 + 2");
  });

  it("saves a run's last turn after a checkpoint that is still uploading", async () => {
    write("conv-slow", "turn 1");
    let go!: () => void;
    let started!: () => void;
    const uploading = new Promise<void>((r) => (started = r));
    s.onUpload = () => {
      s.onUpload = undefined;
      started();
      return new Promise<void>((r) => (go = r));
    };
    store.scheduleSessionCheckpoint("conv-slow");
    await uploading;
    write("conv-slow", "turn 1 + 2");
    let ended = false;
    const flushed = store.flushSessionNow("conv-slow").then(() => (ended = true));
    await new Promise((r) => setTimeout(r, 20));
    expect([ended, saved("conv-slow")]).toEqual([false, "turn 1"]);
    go();
    await flushed;
    store.markSessionIdle("conv-slow");
    expect(saved("conv-slow")).toBe("turn 1 + 2");
  });

  it("doesn't replace a transcript with a shorter one of about the same time", async () => {
    write("conv-short", "turn 1", 48 * HOUR);
    archive("conv-short", "turn 1 + 2", 48 * HOUR - 1000);
    await store.cleanupSessions();
    expect(saved("conv-short")).toBe("turn 1 + 2");
  });

  it("leaves the copy a run's restore may go back to", async () => {
    write("conv-back.stale-1", "turn 1", 48 * HOUR);
    write("conv-back.restore-1a2b3c4d", "turn 1 + 2", 48 * HOUR);
    store.markSessionActive("conv-back");
    await store.cleanupSessions();
    expect([local("conv-back.stale-1"), local("conv-back.restore-1a2b3c4d")]).toEqual(["turn 1", "turn 1 + 2"]);
    store.markSessionIdle("conv-back");
    await store.cleanupSessions();
    expect(local("conv-back.stale-1")).toBeNull();
  });

  it("leaves nothing behind", async () => {
    write("conv-done", "turn 1", 48 * HOUR);
    await store.cleanupSessions();
    expect(saved("conv-done")).toBe("turn 1");
    expect(readdirSync(path.dirname(store.sessionDir("conv-done"))).filter((n) => n.startsWith("conv-done"))).toEqual([]);
  });
});

describe("a cleared session", () => {
  const cleared = (id: string) => [...s.objects.keys()].some((k) => k.startsWith(`claw-cleared-sessions/${id}/`));
  const mark = (id: string, ago = 0) =>
    s.objects.set(`claw-cleared-sessions/${id}/${new Date(Date.now() - ago).toISOString()}`, { data: Buffer.from("{}"), updated: new Date() });

  it("isn't saved again from another pod's older copy, nor cloned from it", async () => {
    archive("conv-clear", "turn 1", 48 * HOUR);
    await store.deleteSession("conv-clear");
    expect([saved("conv-clear"), cleared("conv-clear")]).toEqual([null, true]);
    write("conv-clear", "turn 1", 48 * HOUR); // the other pod's
    expect(await fork("conv-clear", "conv-clone")).toBe("failed");
    expect(local("conv-clear")).toBeNull();
    write("conv-clear", "turn 1", 48 * HOUR);
    expect(await store.sessionExistsAnywhere("conv-clear")).toBe(false);
    write("conv-clear", "turn 1", 48 * HOUR);
    await store.cleanupSessions();
    expect([saved("conv-clear"), local("conv-clear")]).toEqual([null, null]);
    expect(await store.ensureFreshSession("conv-clear")).toBe("fresh-start");
  });

  it("isn't read or cloned while a run here holds the older copy", async () => {
    const file = "notes.txt"; // a sealed transcript is only cloned with a token
    write("conv-open", "turn 1", HOUR, file);
    expect(await fork("conv-open", "conv-open-clone")).toBe("copied");
    await store.deleteSession("conv-held");
    write("conv-held", "turn 1", HOUR, file);
    store.markSessionActive("conv-held");
    expect(await store.dropClearedCopy("conv-held")).toBe(false);
    expect(await fork("conv-held", "conv-held-clone")).toBe("failed");
    expect(local("conv-held", file)).toBe("turn 1");
    store.markSessionIdle("conv-held");
    expect(await store.dropClearedCopy("conv-held")).toBe(false);
    expect(local("conv-held", file)).toBeNull();
    write("conv-held", "new turn", 0, NEW);
    expect(await store.dropClearedCopy("conv-held")).toBe(true);
  });

  it("gives a clone only its files from after the clear", async () => {
    mark("conv-kept", HOUR);
    write("conv-kept", "old", 2 * HOUR, "old-result.txt");
    write("conv-kept", "new", 0, "new-result.txt");
    store.markSessionActive("conv-kept"); // a run holds it: its old files are still there
    expect(await fork("conv-kept", "conv-kept-clone")).toBe("copied");
    store.markSessionIdle("conv-kept");
    expect(readdirSync(store.sessionDir("conv-kept-clone"))).toEqual(["new-result.txt"]);
  });

  it("isn't used again however late a copy of it was written or uploaded", async () => {
    // Uploaded by a sweep, a checkpoint or a shutdown that ended after the clear.
    mark("conv-late-up", HOUR);
    archive("conv-late-up", "turn 1", 0);
    archive("conv-late-up", "its result", 0, "tool-output.txt");
    expect(await store.sessionExistsAnywhere("conv-late-up")).toBe(false);
    expect(await store.ensureFreshSession("conv-late-up")).toBe("fresh-start");
    expect(local("conv-late-up")).toBeNull();

    // Written by a run that was still going here.
    mark("conv-late-write", HOUR);
    write("conv-late-write", "turn 1 + 2", 0);
    expect(await store.ensureFreshSession("conv-late-write")).toBe("fresh-start");
    expect(local("conv-late-write")).toBeNull();
  });

  it("isn't brought back by a sweep on the pod that cleared it", async () => {
    write("conv-own", "turn 1", 48 * HOUR);
    s.onUpload = async () => {
      s.onUpload = undefined;
      const late = s.objects.get(`claw-sessions/conv-own/${T}`)!;
      await store.deleteSession("conv-own");
      s.objects.set(`claw-sessions/conv-own/${T}`, late); // the upload ends after the clear
    };
    await store.cleanupSessions();
    expect(saved("conv-own")).toBe("turn 1");
    expect(await store.ensureFreshSession("conv-own")).toBe("fresh-start");
    expect(local("conv-own")).toBeNull();
  });

  it("keeps what is written after the clear, in every later sweep and restore", async () => {
    mark("conv-again", 72 * HOUR);
    mark("conv-again", 60 * HOUR);
    const between = named(66 * HOUR);
    const since = named(50 * HOUR);
    write("conv-again", "a turn between the clears", 0, between);
    archive("conv-again", "a turn between the clears", 0, between);
    write("conv-again", "new turn", 48 * HOUR, since);
    archive("conv-again", "turn 1", 0); // uploaded late, so newer by date than the new turn
    expect(await store.ensureFreshSession("conv-again")).toBe("local-fresh");
    expect(local("conv-again", between)).toBeNull();
    write("conv-again", "new turn", 48 * HOUR, since); // the folder is as old as its last turn again
    await store.cleanupSessions();
    expect([saved("conv-again", since), local("conv-again", since)]).toEqual(["new turn", null]);
    expect(await store.ensureFreshSession("conv-again")).toBe("restored-missing");
    expect([local("conv-again"), local("conv-again", between), local("conv-again", since)]).toEqual([null, null, "new turn"]);
  });

  it("saves nothing of it, also what a tool or a debug file added later", async () => {
    for (const end of ["sweep", "shutdown"] as const) {
      const id = `conv-late-${end}`;
      mark(id, 60 * HOUR);
      write(id, "turn 1", 48 * HOUR);
      write(id, "its result", 48 * HOUR, "tool-output.txt");
      if (end === "sweep") await store.cleanupSessions();
      else {
        store.markSessionActive(id);
        await store.flushAllActiveSessions(10_000);
        store.markSessionIdle(id);
      }
      expect([saved(id), saved(id, "tool-output.txt")]).toEqual([null, null]);
    }
  });

  it("is deleted although a run saves a new turn meanwhile", async () => {
    archive("conv-busy", "turn 1", HOUR);
    s.onDelete = () => void archive("conv-busy", "new turn", 0, NEW);
    await store.deleteSession("conv-busy");
    expect([saved("conv-busy"), saved("conv-busy", NEW)]).toEqual([null, "new turn"]);
  });

  it("is deleted although another pod has begun a new session before the archive is listed", async () => {
    archive("conv-begun", "turn 1", HOUR);
    s.onList = (prefix) => {
      if (!prefix.startsWith("claw-sessions/") || !cleared("conv-begun")) return;
      s.onList = undefined;
      archive("conv-begun", "new turn", 0, NEW);
    };
    await store.deleteSession("conv-begun");
    expect([saved("conv-begun"), saved("conv-begun", NEW)]).toEqual([null, "new turn"]);
  });

  it("ends every transcript there is, and comes before every later one, whatever the pods' clocks say", async () => {
    const ahead = named(-5 * 60_000);
    archive("conv-clocks", "turn 1", 0, named(500));
    archive("conv-clocks", "turn 1", 0, ahead);
    await store.deleteSession("conv-clocks");
    expect([...s.objects.keys()].filter((k) => k.startsWith("claw-sessions/"))).toEqual([]);
    // Its next run's transcript is named after the clear, although this pod's clock is behind it.
    expect(await store.ensureFreshSession("conv-clocks")).toBe("fresh-start");
    const next = path.basename(newTranscriptPath("", "abc", store.lastClearOf("conv-clocks")));
    write("conv-clocks", "new turn", 0, next);
    expect(await store.ensureFreshSession("conv-clocks")).toBe("local-fresh");
    await store.deleteSession("conv-clocks");
    expect(await store.ensureFreshSession("conv-clocks")).toBe("fresh-start");
    // Only the latest mark is kept.
    expect([...s.objects.keys()].filter((k) => k.startsWith("claw-cleared-sessions/conv-clocks/"))).toHaveLength(1);
  });

  it("isn't saved by a run that outlasts the clear", async () => {
    mark("conv-outlasts");
    write("conv-outlasts", "turn 1 + 2", -1000);
    write("conv-outlasts", "its result", HOUR, "tool-output.txt");
    expect(await store.flushSessionNow("conv-outlasts")).toBe(true);
    expect([saved("conv-outlasts"), saved("conv-outlasts", "tool-output.txt")]).toEqual([null, null]);
    // When storage can't say whether it was cleared, the turn is saved.
    s.markFails = true;
    expect(await store.flushSessionNow("conv-outlasts")).toBe(true);
    expect(saved("conv-outlasts")).toBe("turn 1 + 2");
  });

  it("isn't branched from while storage can't say whether it was cleared", async () => {
    write("conv-unsure", "turn 1", HOUR);
    s.markFails = true;
    expect(await store.branchSession("conv-unsure", "conv-unsure__branch__1")).toBe("failed");
    expect(existsSync(store.sessionDir("conv-unsure__branch__1"))).toBe(false);
  });

  it("is marked before its folder goes, and is left as it was when it can't be marked", async () => {
    write("conv-first", "turn 1 + 2", HOUR);
    archive("conv-first", "turn 1", 2 * HOUR);
    s.onMark = () => {
      expect(local("conv-first")).toBe("turn 1 + 2");
      throw new Error("socket hang up");
    };
    await expect(store.deleteSession("conv-first")).rejects.toThrow("could not be marked");
    expect([local("conv-first"), saved("conv-first")]).toEqual(["turn 1 + 2", "turn 1"]);
    expect(await store.ensureFreshSession("conv-first")).toBe("local-fresh");
    s.onMark = undefined;
    await store.deleteSession("conv-first");
    expect([local("conv-first"), saved("conv-first")]).toEqual([null, null]);
  });

  it("leaves the session a run here begins while the mark is written", async () => {
    write("conv-begins", "turn 1", HOUR);
    s.onMark = () => {
      rmSync(store.sessionDir("conv-begins"), { recursive: true });
      write("conv-begins", "new turn", 0, NEW);
    };
    await store.deleteSession("conv-begins");
    expect([local("conv-begins"), local("conv-begins", NEW)]).toEqual([null, "new turn"]);
    // One from just before the clear goes.
    s.onMark = undefined;
    const before = named(50);
    write("conv-just", "turn 1", 0, before);
    await store.deleteSession("conv-just");
    expect(local("conv-just", before)).toBeNull();
  });

  it("takes the older results out of a folder that stays", async () => {
    const dir = store.sessionDir("conv-results");
    write("conv-results", "turn 1", HOUR);
    writeFileSync(path.join(dir, "old-result.txt"), "old");
    const then = new Date(Date.now() - HOUR);
    utimesSync(path.join(dir, "old-result.txt"), then, then);
    s.onMark = () => {
      write("conv-results", "new turn", 0, NEW);
      writeFileSync(path.join(dir, "new-result.txt"), "new");
    };
    await store.deleteSession("conv-results");
    expect(readdirSync(dir).sort()).toEqual([NEW, "new-result.txt"].sort());
  });

  it("doesn't hide a newer archive when another call takes it out of the copy", async () => {
    mark("conv-other", 60 * HOUR);
    const since = named(50 * HOUR);
    write("conv-other", "new turn", 48 * HOUR, since);
    write("conv-other", "turn 1", 0);
    archive("conv-other", "new turn + 2", 47 * HOUR, since);
    s.onList = (prefix) => {
      if (prefix.startsWith("claw-cleared-sessions/")) rmSync(path.join(store.sessionDir("conv-other"), T), { force: true });
    };
    expect(await store.ensureFreshSession("conv-other")).toBe("restored-stale");
    expect(local("conv-other", since)).toBe("new turn + 2");
  });

  it("doesn't make what is left beside it look newer than the archive", async () => {
    mark("conv-mixed", 60 * HOUR);
    const since = named(50 * HOUR);
    write("conv-mixed", "turn 1", 0); // an old run wrote to it late
    write("conv-mixed", "new turn", 48 * HOUR, since);
    archive("conv-mixed", "new turn + 2", 47 * HOUR, since);
    // Neither read nor cloned while a run here holds both.
    store.markSessionActive("conv-mixed");
    write("conv-mixed", "turn 1", -HOUR);
    expect(await store.dropClearedCopy("conv-mixed")).toBe(false);
    store.markSessionIdle("conv-mixed");
    expect(await store.ensureFreshSession("conv-mixed")).toBe("restored-stale");
    expect([local("conv-mixed"), local("conv-mixed", since)]).toEqual([null, "new turn + 2"]);
    write("conv-mixed", "turn 1", 0);
    expect(await store.dropClearedCopy("conv-mixed")).toBe(true);
    expect([local("conv-mixed"), local("conv-mixed", since)]).toEqual([null, "new turn + 2"]);
  });

  it("isn't said to exist or not while that is unknown", async () => {
    archive("conv-maybe", "turn 1", HOUR);
    s.listFails = true;
    await expect(store.sessionExistsAnywhere("conv-maybe")).rejects.toThrow("can't tell");
    s.listFails = false;
    expect(await store.sessionExistsAnywhere("conv-maybe")).toBe(true);
    mark("conv-taken", HOUR);
    write("conv-taken", "turn 1", 0);
    store.markSessionActive("conv-taken");
    await expect(store.sessionExistsAnywhere("conv-taken")).rejects.toThrow("was cleared");
    store.markSessionIdle("conv-taken");
  });

  it("goes by the time in the mark's name, not by the mark's own date", async () => {
    mark("conv-moved", 60 * HOUR); // its date is now, as when a bucket is copied
    const since = named(50 * HOUR);
    archive("conv-moved", "new turn", 48 * HOUR, since);
    expect(await store.ensureFreshSession("conv-moved")).toBe("restored-missing");
    expect(local("conv-moved", since)).toBe("new turn");
  });

  it("can be the target of a clone, which is not taken for a cleared one", async () => {
    mark("conv-target", HOUR);
    archive("conv-target", "turn 1", 0);
    write("conv-source", "notes", 48 * HOUR, "notes.txt");
    expect(await store.sessionExistsAnywhere("conv-target")).toBe(false);
    expect(await fork("conv-source", "conv-target")).toBe("copied");
    expect(await store.dropClearedCopy("conv-target")).toBe(true);
  });

  it("saves a clone before it answers, and drops one that can't be saved", async () => {
    write("conv-from", "notes", HOUR, "notes.txt");
    expect(await fork("conv-from", "conv-to")).toBe("copied");
    expect(saved("conv-to", "notes.txt")).toBe("notes");
    s.onUpload = () => {
      throw new Error("socket hang up");
    };
    expect(await fork("conv-from", "conv-to-2")).toBe("failed");
    expect(existsSync(store.sessionDir("conv-to-2"))).toBe(false);
    expect(saved("conv-to-2", "notes.txt")).toBeNull(); // a second try finds nothing there
  });

  it("isn't cloned over a session the target got meanwhile", async () => {
    write("conv-src", "notes", HOUR, "notes.txt");
    const meanwhile = (to: string, happens: () => void) => store.forkSession("conv-src", to, "transfer-token", "signature", async () => happens());
    expect(await meanwhile("conv-here", () => write("conv-here", "its turn", 0, NEW))).toBe("exists");
    expect(await meanwhile("conv-there", () => void archive("conv-there", "its turn", 0, NEW))).toBe("exists");
    expect([local("conv-here", NEW), local("conv-here", "notes.txt"), saved("conv-there", "notes.txt")]).toEqual(["its turn", null, null]);
  });

  it("isn't branched when it is cleared while the branch is made or saved", async () => {
    const lines = [{ i: "0", t: "session" }, { i: "1", t: "message", p: "0", r: "assistant" }, { i: "2", t: "message", p: "1", r: "user" }];
    const source = (id: string) => write(id, lines.map((l) => `${JSON.stringify(l)}\tsealed\n`).join(""), HOUR);
    source("conv-stays");
    expect(await store.branchSession("conv-stays", "conv-stays__branch__1")).toBe("copied");
    const made = "conv-gone-made__branch__1";
    source("conv-gone-made");
    s.onList = (prefix) => {
      if (prefix === `claw-cleared-sessions/${made}/`) mark("conv-gone-made");
    };
    expect(await store.branchSession("conv-gone-made", made)).toBe("failed");
    s.onList = undefined;
    source("conv-gone-saved");
    s.onUpload = () => {
      s.onUpload = undefined;
      mark("conv-gone-saved");
    };
    expect(await store.branchSession("conv-gone-saved", "conv-gone-saved__branch__1")).toBe("failed");
    expect([...s.objects.keys()].filter((k) => k.startsWith("claw-sessions/conv-gone"))).toEqual([]);
    expect(readdirSync(path.dirname(store.sessionDir("x"))).filter((n) => n.startsWith("conv-gone") && n.includes("__branch__"))).toEqual([]);
  });

  it("takes its subagents' transcripts along when it is cleared, branched or cloned", async () => {
    const lines = [{ i: "0", t: "session" }, { i: "1", t: "message", p: "0", r: "assistant" }, { i: "2", t: "message", p: "1", r: "user" }];
    const chat = lines.map((l) => `${JSON.stringify(l)}\tsealed\n`).join("");
    const folder = "subagents/researcher/h1";
    const sub = `${folder}/${T}`;
    mkdirSync(path.join(store.sessionDir("conv-subs"), folder), { recursive: true });
    write("conv-subs", chat, HOUR);
    write("conv-subs", "its answer", HOUR, sub);
    archive("conv-subs", chat, HOUR);
    archive("conv-subs", "its answer", HOUR, sub);

    expect(await store.branchSession("conv-subs", "conv-subs__branch__1")).toBe("copied");
    const [copy] = readdirSync(path.join(store.sessionDir("conv-subs__branch__1"), folder));
    expect(copy).not.toBe(T); // named as new
    expect([local("conv-subs__branch__1", `${folder}/${copy}`), saved("conv-subs__branch__1", `${folder}/${copy}`)]).toEqual(["its answer", "its answer"]);

    await store.deleteSession("conv-subs");
    expect(existsSync(store.sessionDir("conv-subs"))).toBe(false);
    expect([...s.objects.keys()].filter((k) => k.startsWith("claw-sessions/conv-subs/"))).toEqual([]);
    // A copy left elsewhere isn't used again: not alone, nor a newer one of a run that outlasted the clear.
    mkdirSync(path.join(store.sessionDir("conv-subs"), folder), { recursive: true });
    write("conv-subs", chat, 0);
    write("conv-subs", "its answer", 0, sub);
    write("conv-subs", "a late one", 0, `${folder}/${NEW}`);
    expect(await store.archiveSessionToGcs("conv-subs")).toBe(true);
    expect([...s.objects.keys()].filter((k) => k.startsWith("claw-sessions/conv-subs/"))).toEqual([]);
    expect(await store.branchSession("conv-subs", "conv-subs__branch__2")).toBe("failed");
    expect(existsSync(store.sessionDir("conv-subs"))).toBe(false);
  });

  it("gets no copy that was made before its last clear", async () => {
    const lines = [{ i: "0", t: "session" }, { i: "1", t: "message", p: "0", r: "assistant" }, { i: "2", t: "message", p: "1", r: "user" }];
    write("conv-to-clear", lines.map((l) => `${JSON.stringify(l)}\tsealed\n`).join(""), HOUR);
    const target = "conv-to-clear__branch__1";
    s.onUpload = () => {
      s.onUpload = undefined;
      mark(target, -1000);
    };
    expect(await store.branchSession("conv-to-clear", target)).toBe("failed");
    expect(existsSync(store.sessionDir(target))).toBe(false);
    expect([...s.objects.keys()].filter((k) => k.startsWith(`claw-sessions/${target}/`))).toEqual([]);
  });

  it("saves a subagent's transcript again only when it grew", async () => {
    const [same, grew] = ["h1", "h2"].map((h) => `subagents/researcher/${h}/${T}`) as [string, string];
    for (const file of [same, grew]) mkdirSync(path.join(store.sessionDir("conv-many"), path.dirname(file)), { recursive: true });
    write("conv-many", "turn 1", 0);
    for (const file of [same, grew]) write("conv-many", "answer", HOUR, file);
    expect(await store.archiveSessionToGcs("conv-many")).toBe(true);
    expect([saved("conv-many", same), saved("conv-many", grew)]).toEqual(["answer", "answer"]);
    const before = s.objects.get(`claw-sessions/conv-many/${same}`);
    write("conv-many", "answer and more", 0, grew);
    expect(await store.archiveSessionToGcs("conv-many")).toBe(true);
    expect(s.objects.get(`claw-sessions/conv-many/${same}`)).toBe(before);
    expect(saved("conv-many", grew)).toBe("answer and more");
    // While the archive can't be listed, all of it is saved.
    s.listFails = true;
    expect(await store.archiveSessionToGcs("conv-many")).toBe(true);
    expect(s.objects.get(`claw-sessions/conv-many/${same}`)).not.toBe(before);
  });

  it("isn't cloned when the target gets a session while the clone is saved", async () => {
    write("conv-src-2", "notes", HOUR, "notes.txt");
    s.onUpload = () => {
      s.onUpload = undefined;
      archive("conv-late-target", "its turn", 0, NEW);
    };
    expect(await fork("conv-src-2", "conv-late-target")).toBe("exists");
    expect([saved("conv-late-target", NEW), saved("conv-late-target", "notes.txt")]).toEqual(["its turn", null]);
  });

  it("is cloned again after a try that left files behind", async () => {
    archive("conv-again-to", "left", 0, "debug/left.json");
    expect(await store.hasOwnSession("conv-again-to")).toBe(false);
    write("conv-again-from", "notes", HOUR, "notes.txt");
    let failures = 2; // a brief failure is tried again
    s.onUpload = () => {
      if (failures-- > 0) throw new Error("socket hang up");
    };
    expect(await fork("conv-again-from", "conv-again-to")).toBe("copied");
    expect([local("conv-again-to", "notes.txt"), local("conv-again-to", "debug/left.json")]).toEqual(["notes", null]);
  });

  it("is named after a clear that came here while its run was starting", async () => {
    const ahead = named(-60_000);
    write("conv-starting", "turn 1", 0, ahead);
    archive("conv-starting", "turn 1", 0, ahead);
    store.markSessionActive("conv-starting");
    s.onList = (prefix) => {
      if (!prefix.startsWith("claw-sessions/conv-starting/")) return;
      s.onList = undefined;
      clearing = store.deleteSession("conv-starting");
    };
    let clearing: Promise<void> | undefined;
    await store.ensureFreshSession("conv-starting");
    await clearing;
    expect(store.lastClearOf("conv-starting")).toBeGreaterThan(Date.now() + 30_000);
    store.markSessionIdle("conv-starting");
  });

  it("isn't called cleared while storage can't say what there is to clear", async () => {
    write("conv-blind-clear", "turn 1", HOUR);
    for (const fails of ["listFails", "markFails"] as const) {
      s[fails] = true;
      await expect(store.deleteSession("conv-blind-clear")).rejects.toThrow("could not be marked");
      s[fails] = false;
    }
    expect(local("conv-blind-clear")).toBe("turn 1");
  });

  it("is cloned from the archive when another pod has run the source since", async () => {
    write("conv-moved-on", "turn 1", 2 * HOUR, "notes.txt");
    archive("conv-moved-on", "turn 1 + 2", HOUR, "notes.txt");
    expect(await fork("conv-moved-on", "conv-moved-on-clone")).toBe("copied");
    expect(local("conv-moved-on-clone", "notes.txt")).toBe("turn 1 + 2");
    expect(readdirSync(path.dirname(store.sessionDir("x"))).filter((n) => n.includes(".restore-"))).toEqual([]);
  });

  it("lets a run start fresh when it was cleared while a newer copy was downloading", async () => {
    write("conv-stale", "turn 1", 2 * HOUR);
    archive("conv-stale", "turn 1 + 2", HOUR);
    s.onDownload = async () => {
      s.onDownload = undefined;
      s.objects.delete(`claw-sessions/conv-stale/${T}`);
      mark("conv-stale");
    };
    expect(await store.ensureFreshSession("conv-stale")).toBe("fresh-start");
    expect(local("conv-stale")).toBeNull();
  });

  it("leaves a copy a run here made during the lookup", async () => {
    mark("conv-look", HOUR);
    write("conv-look", "turn 1", 2 * HOUR);
    s.onList = () => {
      s.onList = undefined;
      rmSync(store.sessionDir("conv-look"), { recursive: true });
      write("conv-look", "new turn", 0, NEW);
      write("conv-look", "a result", 0, "tool-output.txt");
    };
    expect(await store.dropClearedCopy("conv-look")).toBe(true);
    expect(local("conv-look", NEW)).toBe("new turn");
  });

  it("isn't restored while storage can't say that it was", async () => {
    archive("conv-unknown", "turn 1", HOUR);
    s.markFails = true;
    await expect(store.ensureFreshSession("conv-unknown")).rejects.toThrow("refusing to start");
    expect(local("conv-unknown")).toBeNull();
  });

  it("isn't restored from the old mount", async () => {
    for (const id of ["conv-mount", "conv-unmount"]) {
      mkdirSync(path.join(root, "mount", id), { recursive: true });
      writeFileSync(path.join(root, "mount", id, T), "turn 1");
    }
    expect(await store.ensureFreshSession("conv-mount")).toBe("restored-missing");
    await store.deleteSession("conv-unmount");
    expect(await store.ensureFreshSession("conv-unmount")).toBe("fresh-start");

    // Cleared while the mount's copy is being made.
    mkdirSync(path.join(root, "mount", "conv-mid-mount"), { recursive: true });
    writeFileSync(path.join(root, "mount", "conv-mid-mount", T), "turn 1");
    let marks = 0;
    s.onList = (prefix) => {
      if (prefix.startsWith("claw-cleared-sessions/") && ++marks === 2) mark("conv-mid-mount");
    };
    expect(await store.ensureFreshSession("conv-mid-mount")).toBe("fresh-start");
    s.onList = undefined;

    // Storage stops answering while the mount's copy is being made: not a missing session.
    mkdirSync(path.join(root, "mount", "conv-unsure-mount"), { recursive: true });
    writeFileSync(path.join(root, "mount", "conv-unsure-mount", T), "turn 1");
    let lookups = 0;
    s.onList = (prefix) => {
      if (prefix.startsWith("claw-cleared-sessions/") && ++lookups > 1) s.markFails = true;
    };
    await expect(store.ensureFreshSession("conv-unsure-mount")).rejects.toThrow("refusing to start");
  });

  it("isn't brought back by a restore that was downloading it", async () => {
    archive("conv-restore", "turn 1", HOUR);
    s.onDownload = async () => {
      s.onDownload = undefined;
      await store.deleteSession("conv-restore");
    };
    expect(await store.ensureFreshSession("conv-restore")).toBe("fresh-start");
    expect([saved("conv-restore"), local("conv-restore")]).toEqual([null, null]);
  });

  it("leaves the folder of a run that started while it was being deleted", async () => {
    archive("conv-during", "turn 1", HOUR);
    write("conv-during", "turn 1", HOUR);
    s.onDelete = () => {
      rmSync(store.sessionDir("conv-during"), { recursive: true, force: true });
      write("conv-during", "new turn", 0, NEW);
    };
    await store.deleteSession("conv-during");
    expect(await store.ensureFreshSession("conv-during")).toBe("local-fresh");
  });

  it("isn't called deleted while a part of it is left", async () => {
    archive("conv-stuck", "turn 1", HOUR);
    s.stuck = `claw-sessions/conv-stuck/${T}`;
    await expect(store.deleteSession("conv-stuck")).rejects.toThrow("not fully deleted");
    // What is left is not used again meanwhile.
    expect(await store.ensureFreshSession("conv-stuck")).toBe("fresh-start");
    s.stuck = undefined;
    // Nor a file saved just before the clear, when it is that one that stays.
    archive("conv-stuck", "its result", 1000, "tool-output.txt");
    s.stuck = "claw-sessions/conv-stuck/tool-output.txt";
    await expect(store.deleteSession("conv-stuck")).rejects.toThrow("not fully deleted");
    expect(await store.sessionExistsAnywhere("conv-stuck")).toBe(false);
    s.stuck = undefined;
    await store.deleteSession("conv-stuck");
    expect([saved("conv-stuck"), cleared("conv-stuck")]).toEqual([null, true]);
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
