import { describe, expect, it } from "vitest";
import { isStreamableType } from "./attachment-stream.js";

describe("isStreamableType", () => {
  it.each(["video/mp4", "video/webm", "audio/mpeg", "audio/x-wav", "VIDEO/QuickTime"])("streams %s", (type) => {
    expect(isStreamableType(type)).toBe(true);
  });

  it.each(["text/html", "image/svg+xml", "application/xml", "application/pdf", "", "video/", "video/mp4; text/html", "text/html; video/mp4"])(
    "refuses %s",
    (type) => {
      expect(isStreamableType(type)).toBe(false);
    },
  );
});
