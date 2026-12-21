import { describe, it, expect } from "vitest";

const { TransitKey, transitKeyFromRequest, turnTaskFromBody, isMarker, sealedTaskError, RunSigned, MAX_SEALED_TASK_CHARS } = await import("./transit.js");
const parseTransitKey = (v: unknown) => TransitKey.safeParse(v).data;

const point = "B" + "A".repeat(86);

describe("transit keys", () => {
  it("takes an id and an uncompressed P-256 point, nothing else", () => {
    expect(parseTransitKey({ id: "laptop", publicKey: point })).toEqual({ id: "laptop", publicKey: point });
    expect(parseTransitKey({ id: "laptop", publicKey: "short" })).toBeUndefined();
    expect(parseTransitKey({ id: "has space", publicKey: point })).toBeUndefined();
    expect(parseTransitKey("laptop")).toBeUndefined();
  });

  it("reads the browser's header", () => {
    const req = { headers: { "x-claw-transit-key": `laptop.${point}` } } as never;
    expect(transitKeyFromRequest(req)).toEqual({ id: "laptop", publicKey: point });
  });

  it("ignores a browser that sends no key", () => {
    expect(transitKeyFromRequest({ headers: {} } as never)).toBeUndefined();
  });
});

describe("a chat turn's task", () => {
  const box = { keyId: "intake-1.0a1b2c3d", epk: "B" + "A".repeat(86), sealed: "c2VhbGVk" };

  it("a body without the new fields is a plain turn", () => {
    expect(turnTaskFromBody({ message: "hello" }, "hello", "message")).toEqual({ ok: true });
    expect(turnTaskFromBody({}, undefined, "task")).toEqual({ ok: true });
  });

  it("takes a sealed task with its hint and the title flag", () => {
    expect(turnTaskFromBody({ sealedTask: box }, undefined, "message")).toEqual({ ok: true, sealed: { box, hint: {} } });
    expect(
      turnTaskFromBody({ sealedTask: box, taskHint: { command: "/design", compact: true, control: true }, title: true }, undefined, "task"),
    ).toEqual({ ok: true, sealed: { box, hint: { command: "/design", compact: true, control: true } }, title: true });
  });

  it("a plain turn may ask for a title too", () => {
    expect(turnTaskFromBody({ task: "hello", title: true }, "hello", "task")).toEqual({ ok: true, title: true });
  });

  it("refuses the text and the box together", () => {
    expect(turnTaskFromBody({ message: "hello", sealedTask: box }, "hello", "message")).toEqual({
      ok: false,
      error: "send message or sealedTask, not both",
    });
    expect(turnTaskFromBody({ task: " ", sealedTask: box }, " ", "task").ok).toBe(false);
  });

  it("takes a sealed task of exactly three strings, the box at most 256 KB", () => {
    const refused = (sealedTask: unknown) => turnTaskFromBody({ sealedTask }, undefined, "message").ok === false;
    expect(refused({ ...box, extra: "x" })).toBe(true);
    expect(refused({ keyId: box.keyId, epk: box.epk })).toBe(true);
    expect(refused({ ...box, sealed: 7 })).toBe(true);
    expect(refused({ ...box, sealed: "" })).toBe(true);
    expect(refused("box")).toBe(true);
    expect(refused(null)).toBe(true);
    expect(refused({ ...box, sealed: "A".repeat(MAX_SEALED_TASK_CHARS + 1) })).toBe(true);
    expect(refused({ ...box, sealed: "A".repeat(MAX_SEALED_TASK_CHARS) })).toBe(false);
  });

  it("takes a hint of the three known keys only", () => {
    const refused = (taskHint: unknown) => turnTaskFromBody({ sealedTask: box, taskHint }, undefined, "message").ok === false;
    expect(refused({ command: "design" })).toBe(true);
    expect(refused({ command: "/Design" })).toBe(true);
    expect(refused({ command: "/design it" })).toBe(true);
    expect(refused({ command: `/${"a".repeat(33)}` })).toBe(true);
    expect(refused({ compact: false })).toBe(true);
    expect(refused({ control: "yes" })).toBe(true);
    expect(refused({ text: "anything else" })).toBe(true);
    expect(refused({ command: `/${"a".repeat(32)}` })).toBe(false);
    expect(refused({ command: "/record-skill" })).toBe(false);
  });

  it("a hint goes only with a sealed task, and title is only ever true", () => {
    expect(turnTaskFromBody({ message: "hi", taskHint: { compact: true } }, "hi", "message").ok).toBe(false);
    expect(turnTaskFromBody({ message: "hi", title: false }, "hi", "message").ok).toBe(false);
    expect(turnTaskFromBody({ sealedTask: box, title: "true" }, undefined, "message").ok).toBe(false);
  });

  it("what the signature names: the text, the box, or a message", () => {
    expect(RunSigned.parse({ task: "hello" })).toEqual({ task: "hello" });
    expect(RunSigned.parse({ sealedTask: box, title: true })).toEqual({ sealedTask: box, title: true });
    expect(RunSigned.parse({ message: "msg-1" })).toEqual({ message: "msg-1" });
  });
});

describe("markers and sealed-task errors", () => {
  it("knows a text that is one marker and nothing else", () => {
    expect(isMarker("⟦ref:r_8a00000000000000000000aa⟧")).toBe(true);
    expect(isMarker("see ⟦ref:r_8a00000000000000000000aa⟧")).toBe(false);
    expect(isMarker("ref")).toBe(false);
    expect(isMarker("")).toBe(false);
    expect(isMarker(null)).toBe(false);
  });

  it("names the three sealed-task errors exactly", () => {
    expect(sealedTaskError("intake-key-changed")).toBe("intake-key-changed");
    expect(sealedTaskError("task-seal-refused")).toBe("task-seal-refused");
    expect(sealedTaskError("plain-task-required")).toBe("plain-task-required");
    expect(sealedTaskError("approval-required")).toBeUndefined();
    expect(sealedTaskError("Claw SSE upstream returned 409: intake-key-changed")).toBeUndefined();
    expect(sealedTaskError(undefined)).toBeUndefined();
  });
});
