import { afterEach, describe, expect, it, vi } from "vitest";

const navigated = vi.hoisted(() => [] as string[]);

vi.mock("../sandbox-pw/tools.js", () => ({
  openCheckedAddress: async (url: string) => {
    navigated.push(url);
    return "snapshot";
  },
}));

vi.mock("../claw-auth-url.js", () => ({ clawAuthUrl: () => "http://claw-auth" }));

import { openUrl } from "./tools.js";

const serverRun = { sessionId: "s1", meta: { userId: "u1" } } as never;

function answer(data: Record<string, unknown>) {
  return vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status: 200 }));
}

describe("open-url on a server run", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    navigated.length = 0;
  });

  it("opens in the sandbox browser, never in the user's own", async () => {
    const fetch = answer({ ok: true, content: "Opened in the user's browser panel" });
    vi.stubGlobal("fetch", fetch);
    const result = await openUrl.execute({ url: "https://docs.google.com/" }, serverRun);
    expect(result).toContain("sandbox browser");
    expect(navigated).toEqual(["https://docs.google.com/"]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
