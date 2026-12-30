import { describe, expect, it, vi } from "vitest";

vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: vi.fn() }) }));

const notes = await import("./session-note.js");

describe("session notes", () => {
  it("reads back what was kept, at the same place only", () => {
    const kept = notes.signNote("session:a", { senderId: "u1", text: "héllo" });
    expect(notes.readNote("session:a", kept)).toEqual({ senderId: "u1", text: "héllo" });
    expect(notes.readNote("session:b", kept)).toBeNull();
  });

  it("holds nothing readable, and differs each time", () => {
    const [one, two] = [notes.signNote("k", "some words"), notes.signNote("k", "some words")];
    expect(one).not.toBe(two);
    expect(Buffer.from(one.slice(3), "base64url").toString("latin1")).not.toContain("some words");
  });

  it("reads anything else as absent", () => {
    const kept = notes.signNote("k", { a: 1 });
    const bytes = Buffer.from(kept.slice(3), "base64url");
    bytes[bytes.length - 1]! ^= 1;
    for (const raw of [null, undefined, "", "n1.", "n1.AAAA", JSON.stringify({ a: 1 }), kept.slice(3), `n1.${bytes.toString("base64url")}`, kept.slice(0, 30)]) {
      expect(notes.readNote("k", raw)).toBeNull();
    }
  });
});
