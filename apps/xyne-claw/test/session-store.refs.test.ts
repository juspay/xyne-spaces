import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

let root: string;
let store: typeof import("../src/session-store.js");

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "claw-session-refs-test-"));
  process.env["XYNE_CLAW_DATA_DIR"] = root;
  store = await import("../src/session-store.js");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("sessionRefIds", () => {
  it("lists each reference a session's history points at, once", async () => {
    const dir = store.sessionDir("conv-refs");
    await mkdir(dir, { recursive: true });
    const a = "r_00000000000000000000000a";
    const b = "r_00000000000000000000000b";
    await writeFile(path.join(dir, "s.jsonl"), `{"content":"⟦ref:${a}⟧ and ⟦ref:${b}⟧"}\n{"content":"⟦ref:${a}⟧"}\n`);
    await writeFile(path.join(dir, "notes.txt"), `⟦ref:r_00000000000000000000000c⟧`);
    expect((await store.sessionRefIds("conv-refs")).sort()).toEqual([a, b]);
    expect(await store.sessionRefIds("conv-none")).toEqual([]);
  });

  it("reads a sealed transcript's reference ids from its line metadata, without opening it", async () => {
    const dir = store.sessionDir("conv-sealed");
    await mkdir(dir, { recursive: true });
    const a = "r_0000000000000000000000aa";
    await writeFile(path.join(dir, "1_s.jsonl.enc"), `{"i":"e1","t":"message","r":"user","f":["${a}"]}\txce1.sealed\n{"i":"e2","t":"message","r":"assistant"}\txce1.sealed\n`);
    expect(await store.sessionRefIds("conv-sealed")).toEqual([a]);
  });
});
