import { afterEach, describe, expect, it } from "vitest";
import { parseLane, spacesTransitLaneHeaders, withSpacesTransitLane } from "./spaces-transit-lane.js";

describe("Spaces transit lane", () => {
  afterEach(() => {
    delete process.env["XYNE_SPACES_TRANSIT_LANE"];
  });

  it("asks for the data plane's lane only inside a call that named it", async () => {
    expect(spacesTransitLaneHeaders()).toEqual({});
    await withSpacesTransitLane("2", async () => {
      await Promise.resolve();
      expect(spacesTransitLaneHeaders()).toEqual({ "x-claw-transit-lane": "2" });
    });
    expect(spacesTransitLaneHeaders()).toEqual({});
  });

  it("an MCP child takes the deployment's lane from its env", () => {
    process.env["XYNE_SPACES_TRANSIT_LANE"] = "1";
    expect(spacesTransitLaneHeaders()).toEqual({ "x-claw-transit-lane": "1" });
  });

  it("accepts only a version number", () => {
    expect(parseLane("3")).toBe("3");
    expect(parseLane(["4"])).toBe("4");
    expect(parseLane("claw")).toBeUndefined();
    expect(parseLane(undefined)).toBeUndefined();
  });
});
