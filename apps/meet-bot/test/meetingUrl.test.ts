import { describe, expect, it } from "vitest";
import { parseMeetingUrl } from "../src/meetingUrl.js";

describe("parseMeetingUrl", () => {
  it("reads a Meet link, with or without scheme, query or case", () => {
    const expected = { code: "abc-defg-hij", url: "https://meet.google.com/abc-defg-hij" };
    expect(parseMeetingUrl("https://meet.google.com/abc-defg-hij")).toEqual(expected);
    expect(parseMeetingUrl("  meet.google.com/ABC-DEFG-HIJ?authuser=1 ")).toEqual(expected);
    expect(parseMeetingUrl("http://meet.google.com/abc-defg-hij/")).toEqual(expected);
  });

  it("refuses anything else", () => {
    for (const link of [
      "",
      "not a url",
      "https://meet.google.com/",
      "https://meet.google.com/abc-defg",
      "https://meet.google.com/abc-defg-hij/extra",
      "https://meet.google.com.evil.example/abc-defg-hij",
      "https://evil.example/abc-defg-hij",
      "https://teams.microsoft.com/meet/123456789",
    ]) {
      expect(parseMeetingUrl(link), link).toBeNull();
    }
  });
});
