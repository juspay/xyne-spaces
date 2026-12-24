import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../claw-auth-url.js", () => ({ clawAuthUrl: () => "http://claw-auth" }));

import { pageClick, pageRead } from "./tools.js";

const serverRun = { sessionId: "s1", meta: { userId: "u1" }, serviceAuth: () => ({}) } as never;

function answer(data: Record<string, unknown>) {
  return vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status: 200 }));
}

describe("browser panel tools on a server run", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the user's desktop panel when it answers", async () => {
    const fetchMock = answer({ ok: true, content: "Title: Example" });
    vi.stubGlobal("fetch", fetchMock);
    expect(await pageRead.execute({}, serverRun)).toBe("Title: Example");
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ userId: "u1", sessionId: "s1", toolName: "page-read" });
  });

  it("returns a panel screenshot as an image attachment the model can see", async () => {
    vi.stubGlobal("fetch", answer({ ok: true, content: "Title: Example", image: { data: "iVBORw0KGgo=", mimeType: "image/png" } }));
    expect(await pageRead.execute({}, serverRun)).toBe("[ATTACHMENT:page-read.png:image/png]\niVBORw0KGgo=\nTitle: Example");
  });

  it("names the sandbox browser's own tool when the desktop panel is unavailable", async () => {
    vi.stubGlobal("fetch", answer({ ok: false, content: "not from the Xyne AI screen", unavailable: true }));
    expect(await pageClick.execute({ ref: "e3" }, serverRun)).toContain("use sandbox-pw-click");
  });

  it("names the sandbox browser's own tool when claw-auth cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 502 })));
    expect(await pageRead.execute({}, serverRun)).toContain("use sandbox-pw-snapshot");
  });

  it("does not try the desktop without a session", async () => {
    const fetchMock = answer({ ok: true, content: "x" });
    vi.stubGlobal("fetch", fetchMock);
    expect(await pageRead.execute({}, { meta: { userId: "u1" } } as never)).toContain("use sandbox-pw-snapshot");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
