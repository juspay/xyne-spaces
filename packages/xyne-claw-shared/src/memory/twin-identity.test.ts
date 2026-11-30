import { describe, it, expect } from "vitest";
import { DIGITAL_TWIN_SLUG, isDigitalTwinAgent } from "./types.js";

describe("digital twin identity", () => {
  it("pins the slug", () => {
    expect(DIGITAL_TWIN_SLUG).toBe("digital-twin");
  });

  it("matches every look-alike slug", () => {
    expect(isDigitalTwinAgent("digital-twin")).toBe(true);
    expect(isDigitalTwinAgent("Digital--Twin")).toBe(true);
    expect(isDigitalTwinAgent("digital_twin")).toBe(true);
    expect(isDigitalTwinAgent(" digital twin ")).toBe(true);
  });

  it("rejects empty, blank, nullish and other agents", () => {
    expect(isDigitalTwinAgent("")).toBe(false);
    expect(isDigitalTwinAgent("  ")).toBe(false);
    expect(isDigitalTwinAgent(undefined)).toBe(false);
    expect(isDigitalTwinAgent(null)).toBe(false);
    expect(isDigitalTwinAgent("assistant")).toBe(false);
    expect(isDigitalTwinAgent("digital-twin-2")).toBe(false);
  });
});
