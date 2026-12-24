import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../claw-auth-url.js", () => ({ clawAuthUrl: () => "http://claw-auth" }));

import { openUrl } from "./tools.js";

const serverRun = { sessionId: "s1", meta: { userId: "u1" } } as never;

function answer(data: Record<string, unknown>) {
  return vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status: 200 }));
}

describe("open-url on a server run", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the page in the user's Xyne AI browser panel when it is watching", async () => {
    vi.stubGlobal("fetch", answer({ ok: true, content: "Opened https://docs.google.com/ in the user's browser panel" }));
    const result = await openUrl.execute({ url: "https://docs.google.com/" }, serverRun);
    expect(result).toContain("browser panel");
  });

  it("names the sandbox browser's own tool otherwise", async () => {
    vi.stubGlobal("fetch", answer({ ok: false, content: "not watching", unavailable: true }));
    const result = await openUrl.execute({ url: "https://docs.google.com/" }, serverRun);
    expect(result).toContain("use sandbox-pw-navigate");
  });
});
