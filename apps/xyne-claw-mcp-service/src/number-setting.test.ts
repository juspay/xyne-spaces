import { afterEach, expect, it, vi } from "vitest";
import { numberSetting } from "./number-setting.js";

afterEach(() => void vi.unstubAllEnvs());

it.each([["", 7], [" ", 7], ["many", 7], ["5s", 7], ["0", 7], ["-3", 7], ["Infinity", 7], ["20", 20], [" 20 ", 20]])("%j gives %d", (value, expected) => {
  vi.stubEnv("SOME_LIMIT", value);
  expect(numberSetting("SOME_LIMIT", 7)).toBe(expected);
});

it("takes the default when it isn't set, and 0 where 0 has a meaning", () => {
  expect(numberSetting("SOME_LIMIT", 7)).toBe(7);
  vi.stubEnv("SOME_LIMIT", "0");
  expect(numberSetting("SOME_LIMIT", 7, 0)).toBe(0);
});
