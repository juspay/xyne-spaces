import { describe, expect, it } from "vitest";
import { chatMessageFromPage, speakerFromPage } from "../src/meetPage.js";

describe("speakerFromPage", () => {
  it("credits a tile once its name is shown", () => {
    expect(speakerFromPage("tile-1", " Mayank Bansal ")).toEqual({ key: "tile-1", name: "Mayank Bansal" });
  });

  it("credits no one while a tile has no name yet, so no stand-in name sticks to them", () => {
    expect(speakerFromPage("tile-1", null)).toBeNull();
    expect(speakerFromPage("tile-1", "")).toBeNull();
    expect(speakerFromPage("tile-1", "   ")).toBeNull();
  });

  it("credits no one without a tile", () => {
    expect(speakerFromPage(null, "Mayank Bansal")).toBeNull();
    expect(speakerFromPage("", "Mayank Bansal")).toBeNull();
    expect(speakerFromPage(42, "Mayank Bansal")).toBeNull();
  });
});

describe("chatMessageFromPage", () => {
  it("keeps a message, trimmed", () => {
    expect(chatMessageFromPage(" m-1 ", " Ana ", " hi there ", 1765800000123.4)).toEqual({
      id: "m-1",
      sender: "Ana",
      text: "hi there",
      sentAt: 1765800000123,
    });
  });

  it("names a sender Meet doesn't show Unknown", () => {
    expect(chatMessageFromPage("m-1", "", "hi", 1)?.sender).toBe("Unknown");
    expect(chatMessageFromPage("m-1", null, "hi", 1)?.sender).toBe("Unknown");
  });

  it("drops what isn't a message", () => {
    expect(chatMessageFromPage("", "Ana", "hi", 1)).toBeNull();
    expect(chatMessageFromPage("m-1", "Ana", "   ", 1)).toBeNull();
    expect(chatMessageFromPage("m-1", "Ana", 3, 1)).toBeNull();
    expect(chatMessageFromPage("m-1", "Ana", "hi", Number.NaN)).toBeNull();
    expect(chatMessageFromPage("m-1", "Ana", "hi", -1)).toBeNull();
  });

  it("bounds long fields", () => {
    const message = chatMessageFromPage("i".repeat(500), "s".repeat(500), "t".repeat(9000), 1);
    expect([message?.id.length, message?.sender.length, message?.text.length]).toEqual([200, 200, 8000]);
  });
});
