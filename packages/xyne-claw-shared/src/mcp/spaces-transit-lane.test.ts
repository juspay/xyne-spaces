import { describe, expect, it } from "vitest";
import { parseLane } from "./spaces-transit-lane.js";

describe("Spaces transit lane", () => {
  it("accepts only a version number", () => {
    expect(parseLane("3")).toBe("3");
    expect(parseLane(["4"])).toBe("4");
    expect(parseLane("claw")).toBeUndefined();
    expect(parseLane(undefined)).toBeUndefined();
  });
});
