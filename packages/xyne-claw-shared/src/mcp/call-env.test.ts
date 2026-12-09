import { afterEach, describe, expect, it } from "vitest";
import { callEnv, withCallEnv } from "./call-env.js";

afterEach(() => {
  delete process.env["XYNE_SPACES_TOKEN"];
});

describe("callEnv", () => {
  it("reads process.env outside a call", () => {
    process.env["XYNE_SPACES_TOKEN"] = "process";
    expect(callEnv("XYNE_SPACES_TOKEN")).toBe("process");
  });

  it("gives each concurrent call its own values, and process.env for the rest", async () => {
    process.env["XYNE_SPACES_TOKEN"] = "process";
    process.env["XYNE_SPACES_URL"] = "https://spaces.example";
    const read = (token: string, delayMs: number) =>
      withCallEnv({ XYNE_SPACES_TOKEN: token }, async () => {
        await new Promise((r) => setTimeout(r, delayMs));
        return [callEnv("XYNE_SPACES_TOKEN"), callEnv("XYNE_SPACES_URL")];
      });
    expect(await Promise.all([read("a", 20), read("b", 1)])).toEqual([
      ["a", "https://spaces.example"],
      ["b", "https://spaces.example"],
    ]);
    expect(withCallEnv({ XYNE_SPACES_TOKEN: "" }, () => callEnv("XYNE_SPACES_TOKEN"))).toBe("");
    delete process.env["XYNE_SPACES_URL"];
  });
});
