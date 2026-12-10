import { describe, it, expect } from "vitest";

const { TransitKey, transitKeyFromRequest } = await import("./transit.js");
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
