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
  it("reads no references from plaintext files: every transcript is sealed", async () => {
    const dir = store.sessionDir("conv-refs");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "s.jsonl"), `{"content":"⟦ref:r_00000000000000000000000a⟧"}\n`);
    await writeFile(path.join(dir, "notes.txt"), `⟦ref:r_00000000000000000000000c⟧`);
    expect(await store.sessionRefIds("conv-refs")).toEqual([]);
    expect(await store.sessionRefIds("conv-none")).toEqual([]);
  });

  it("reads a sealed transcript's reference ids from its line metadata, without opening it", async () => {
    const dir = store.sessionDir("conv-sealed");
    await mkdir(dir, { recursive: true });
    const a = "r_0000000000000000000000aa";
    await writeFile(path.join(dir, "1_s.jsonl.enc"), `{"i":"e1","t":"message","r":"user","f":["${a}"]}\txce1.sealed\n{"i":"e2","t":"message","r":"assistant"}\txce1.sealed\n`);
    expect(await store.sessionRefIds("conv-sealed")).toEqual([a]);
    const sub = path.join(dir, "subagents", "researcher", "h1");
    const b = "r_0000000000000000000000bb";
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, "1_s.jsonl.enc"), `{"i":"e1","t":"message","r":"user","f":["${b}"]}\txce1.sealed\n`);
    expect((await store.sessionRefIds("conv-sealed")).sort()).toEqual([a, b]);
  });
});

it("a session's folder is one name right under the sessions root", () => {
  for (const name of ["conv", "conv_helper", "conv-eval-a.b", "a2a_1_my.agent", "conv..x"]) {
    expect(store.sessionDir(name)).toBe(path.join(root, "sessions", name));
  }
  for (const name of ["..", ".", "a/b", "/a", "a2a_1_/../conv", "a\\b", "a\0b"]) {
    expect(() => store.sessionDir(name), name).toThrow("not a session's name");
  }
});
