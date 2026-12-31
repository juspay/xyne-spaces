import { describe, expect, it } from "vitest";
import { speakerFromPage } from "../src/meetPage.js";

describe("speakerFromPage", () => {
  it("credits a tile once its name is shown", () => {
    expect(speakerFromPage("tile-1", " Mayank Bansal ")).toEqual({ key: "tile-1", name: "Mayank Bansal" });
  });

  it("credits no one while a tile has no name yet, so no stand-in name sticks to them", () => {
    expect(speakerFromPage("tile-1", null)).toBeNull();
    expect(speakerFromPage("tile-1", "")).toBeNull();
    expect(speakerFromPage("tile-1", "   ")).toBeNull();
  });

  it("cuts a name to what Meet itself would show, and takes no endless id", () => {
    expect(speakerFromPage("tile-1", "A".repeat(10_000))?.name).toHaveLength(100);
    expect(speakerFromPage("t".repeat(10_000), "Asha")).toBeNull();
  });

  it("credits no one without a tile", () => {
    expect(speakerFromPage(null, "Mayank Bansal")).toBeNull();
    expect(speakerFromPage("", "Mayank Bansal")).toBeNull();
    expect(speakerFromPage(42, "Mayank Bansal")).toBeNull();
  });
});
