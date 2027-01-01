import { afterEach, expect, it, vi } from "vitest";
import { appFetchBuffer, spacesFetchBuffer } from "./xyne-spaces-client.js";

afterEach(() => vi.unstubAllGlobals());

it("a download stops at the limit it was given", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("0123456789")));
  const auth = { baseUrl: "http://spaces", token: "t" };
  for (const download of [spacesFetchBuffer, appFetchBuffer]) {
    await expect(download("/f", auth, 9)).rejects.toMatchObject({ code: "response-too-large" });
    expect((await download("/f", auth, 10)).buffer.toString()).toBe("0123456789");
  }
});
