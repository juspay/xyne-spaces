import { describe, it, expect } from "vitest";

const { isSealedText, sealedTaskFromBody, TransitKey, transitKeyFromRequest } = await import("./transit.js");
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

describe("a sealed chat turn", () => {
  const box = { keyId: "intake-1", epk: "e", sealed: "s" };

  it("is a body with sealedTask in place of the text; without it the body is unchanged", () => {
    expect(sealedTaskFromBody({ message: "hi" }, "hi", "message")).toEqual({ ok: true });
    expect(sealedTaskFromBody({ sealedTask: box }, undefined, "message")).toEqual({ ok: true, sealedTask: box, signed: { sealedTask: box } });
    expect(sealedTaskFromBody({ sealedTask: box, message: "hi" }, "hi", "message")).toEqual({ ok: false, error: "send message or sealedTask, not both" });
  });

  it("carries one known command in the open", () => {
    expect(sealedTaskFromBody({ sealedTask: box, command: "/design" }, undefined, "task")).toEqual({ ok: true, sealedTask: box, command: "/design", signed: { sealedTask: box, command: "/design" } });
    for (const command of ["/goal fix the report", "/unknown", "design", "", 1]) {
      expect(sealedTaskFromBody({ sealedTask: box, command }, undefined, "task").ok).toBe(false);
    }
  });

  it("asks for the chat's title with title: true only", () => {
    expect(sealedTaskFromBody({ sealedTask: box, title: true, command: "/goal" }, undefined, "task")).toMatchObject({ ok: true, signed: { sealedTask: box, title: true, command: "/goal" } });
    for (const title of [false, "yes", 1]) expect(sealedTaskFromBody({ sealedTask: box, title }, undefined, "task").ok).toBe(false);
  });

  it("takes three non-empty strings and nothing else", () => {
    for (const sealedTask of [{ ...box, keyId: "" }, { keyId: "k", epk: "e" }, { ...box, extra: 1 }, { ...box, sealed: "x".repeat(262145) }, "box"]) {
      expect(sealedTaskFromBody({ sealedTask }, undefined, "task").ok).toBe(false);
    }
  });

  it("is stored as one marker, which isSealedText recognises", () => {
    expect(isSealedText(`⟦ref:r_${"0a".repeat(12)}⟧`)).toBe(true);
    expect(isSealedText(`see ⟦ref:r_${"0a".repeat(12)}⟧`)).toBe(false);
    expect(isSealedText("⟦ref:r_short⟧")).toBe(false);
    expect(isSealedText(undefined)).toBe(false);
  });
});
