import { describe, expect, it } from "vitest";
import { INTERNAL_CONNECTOR_TYPES, selectStaticAdapters } from "./static-adapters.js";

describe("internal connectors", () => {
  it("are offered by default", () => {
    const all = selectStaticAdapters(true);
    for (const type of INTERNAL_CONNECTOR_TYPES) expect(all).toHaveProperty(type);
  });

  it("are left out on a client stack, and nothing else is", () => {
    const all = selectStaticAdapters(true);
    const client = selectStaticAdapters(false);
    for (const type of INTERNAL_CONNECTOR_TYPES) expect(client).not.toHaveProperty(type);
    expect(Object.keys(client).sort()).toEqual(
      Object.keys(all)
        .filter((type) => !INTERNAL_CONNECTOR_TYPES.has(type))
        .sort(),
    );
  });
});
