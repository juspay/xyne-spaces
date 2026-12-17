import { describe, expect, it } from "vitest";
import { hasHiddenCharacter, holdsHiddenCharacter, visible, visibleText } from "./hidden-characters.js";

const range = (from: number, to = from): string[] => Array.from({ length: to - from + 1 }, (_, index) => String.fromCodePoint(from + index));
const HIDDEN = [
  ...range(0x00, 0x08), ...range(0x0b, 0x1f), ...range(0x7f, 0x9f), ...range(0xad), ...range(0x34f), ...range(0x61c), ...range(0x115f, 0x1160), ...range(0x17b4, 0x17b5), ...range(0x180b, 0x180f),
  ...range(0x200b, 0x200f), ...range(0x2028, 0x202e), ...range(0x2060, 0x206f), ...range(0x2800), ...range(0x3164), ...range(0xfe00, 0xfe0f), ...range(0xfeff), ...range(0xffa0), ...range(0xfff9, 0xfffb),
  ...range(0xe0000, 0xe007f), ...range(0xe0100, 0xe01ef), "\ud800", "\udc00",
];

describe("characters a reader doesn't see", () => {
  it("finds each of them, anywhere in a text", () => {
    expect(HIDDEN.filter((character) => !hasHiddenCharacter(`a${character}b`)).map((character) => character.codePointAt(0)!.toString(16))).toEqual([]);
  });

  it("takes what a person can read: every printable ASCII character, tab, new line, other scripts and plain emoji", () => {
    for (const text of [range(0x20, 0x7e).join(""), "a\tb\nc", "Über café – naïve… “x”", "日本語 हिन्दी العربية 한국어 ไทย", "🚀✅", ""]) expect(hasHiddenCharacter(text), text).toBe(false);
  });

  it("looks in every text of a value, and in the names of its members", () => {
    expect(holdsHiddenCharacter({ a: [1, null, { b: "x\u200b" }] })).toBe(true);
    expect(holdsHiddenCharacter({ "a\u200b": 1 })).toBe(true);
    expect(holdsHiddenCharacter({ a: [1, null, true, { b: "x" }], c: undefined })).toBe(false);
  });

  it("writes one as its number and leaves the rest as it is", () => {
    expect(visibleText("cu\u00adrl\t\u{e0041}\n\ud800")).toBe("cu[U+00AD]rl\t[U+E0041]\n[U+D800]");
    expect(visible({ "a\u200b": ["b\u202e", 1, null, true] })).toEqual({ "a[U+200B]": ["b[U+202E]", 1, null, true] });
    expect(HIDDEN.filter((character) => hasHiddenCharacter(visibleText(character)))).toEqual([]);
  });
});
