import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../claw-auth-url.js", () => ({ clawAuthUrl: () => "http://claw-auth" }));

import { openInPanel, showAgentThreads, workspacePanel } from "./tools.js";

const threadRun = { sessionId: "s1", meta: { userId: "u1" } } as never;

function answer(data: Record<string, unknown>) {
  return vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(JSON.stringify({ success: true, data }), { status: 200 }),
  );
}

function sentBody(fetchMock: ReturnType<typeof answer>): Record<string, unknown> {
  const init = fetchMock.mock.calls[0]?.[1];
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

describe("open-in-panel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks claw-auth to open a link in the panel", async () => {
    const fetchMock = answer({ ok: true, content: "Opened https://example.com in the workspace panel" });
    vi.stubGlobal("fetch", fetchMock);
    const result = await openInPanel.execute({ url: "https://example.com", title: "Example" }, threadRun);
    expect(result).toContain("workspace panel");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://claw-auth/claw/api/v1/internal/panel/call");
    expect(sentBody(fetchMock)).toEqual({
      toolName: "open-in-panel",
      params: { url: "https://example.com", title: "Example" },
    });
  });

  it("asks claw-auth to open a file by name", async () => {
    const fetchMock = answer({ ok: true, content: "Opened report.pdf in the workspace panel" });
    vi.stubGlobal("fetch", fetchMock);
    await openInPanel.execute({ file: " report.pdf " }, threadRun);
    expect(sentBody(fetchMock)).toMatchObject({ params: { file: "report.pdf" } });
  });

  it("hands back the link when no panel can take it", async () => {
    vi.stubGlobal("fetch", answer({ ok: false, content: "No panel here.", unavailable: true }));
    const result = await openInPanel.execute({ url: "https://example.com" }, threadRun);
    expect(result).toContain("No panel here.");
    expect(result).toContain("Share the link with the user instead: https://example.com");
  });

  it("passes on why a file could not be found", async () => {
    vi.stubGlobal("fetch", answer({ ok: false, content: 'There is nothing named "x" in this conversation.' }));
    const result = await openInPanel.execute({ file: "x" }, threadRun);
    expect(result).toBe('There is nothing named "x" in this conversation.');
  });

  it("hands back the link when claw-auth can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 502 })));
    const result = await openInPanel.execute({ url: "https://example.com" }, threadRun);
    expect(result).toContain("status 502");
    expect(result).toContain("https://example.com");
  });

  it("rejects a call with neither a link nor a file", async () => {
    const fetchMock = answer({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    expect(await openInPanel.execute({}, threadRun)).toMatch(/^Error/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks claw-auth for an empty browser tab", async () => {
    const fetchMock = answer({ ok: true, content: "Opened an empty browser tab in the workspace panel" });
    vi.stubGlobal("fetch", fetchMock);
    const result = await openInPanel.execute({ browser: true }, threadRun);
    expect(result).toContain("browser tab");
    expect(sentBody(fetchMock)).toMatchObject({ params: { browser: true } });
  });

  it("asks claw-auth to just open the panel", async () => {
    const fetchMock = answer({ ok: true, content: "Opened the workspace panel" });
    vi.stubGlobal("fetch", fetchMock);
    await openInPanel.execute({ panel: true }, threadRun);
    expect(sentBody(fetchMock)).toMatchObject({ params: { panel: true } });
  });

  it("prefers a named link over the empty browser", async () => {
    const fetchMock = answer({ ok: true, content: "Opened" });
    vi.stubGlobal("fetch", fetchMock);
    await openInPanel.execute({ browser: true, url: "https://example.com" }, threadRun);
    expect(sentBody(fetchMock)).toMatchObject({ params: { url: "https://example.com" } });
  });

  it("rejects a link that is not http(s)", async () => {
    expect(await openInPanel.execute({ url: "javascript:alert(1)" }, threadRun)).toMatch(/^Error/);
  });

  it("hands back the link when the run has no user", async () => {
    const result = await openInPanel.execute({ url: "https://example.com" }, { sessionId: "s1", meta: {} } as never);
    expect(result).toContain("https://example.com");
  });
});

describe("show-agent-threads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks claw-auth to change the sidebar setting", async () => {
    const fetchMock = answer({ ok: true, content: "Turned on agent threads" });
    vi.stubGlobal("fetch", fetchMock);
    const result = await showAgentThreads.execute({ show: true }, threadRun);
    expect(result).toBe("Turned on agent threads");
    expect(sentBody(fetchMock)).toMatchObject({ toolName: "show-agent-threads", params: { show: true } });
  });

  it("needs a true or false", async () => {
    const fetchMock = answer({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    expect(await showAgentThreads.execute({ show: "yes" }, threadRun)).toMatch(/^Error/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("points to Settings when it can't reach claw-auth", async () => {
    expect(await showAgentThreads.execute({ show: false }, {} as never)).toContain("Settings");
  });
});

describe("workspace-panel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks claw-auth to switch the panel to a section", async () => {
    const fetchMock = answer({ ok: true, content: "Showed files in the panel." });
    vi.stubGlobal("fetch", fetchMock);
    const result = await workspacePanel.execute({ action: "section", section: "Files", tab: "x" }, threadRun);
    expect(result).toBe("Showed files in the panel.");
    expect(sentBody(fetchMock)).toMatchObject({ toolName: "workspace-panel", params: { action: "section", section: "files" } });
    expect(sentBody(fetchMock)["params"]).not.toHaveProperty("tab");
  });

  it("names the tab to close, or none for the current one", async () => {
    const fetchMock = answer({ ok: true, content: "Closed." });
    vi.stubGlobal("fetch", fetchMock);
    await workspacePanel.execute({ action: "close-tab", tab: " tasks.csv " }, threadRun);
    expect(sentBody(fetchMock)).toMatchObject({ params: { action: "close-tab", tab: "tasks.csv" } });
    const current = answer({ ok: true, content: "Closed." });
    vi.stubGlobal("fetch", current);
    await workspacePanel.execute({ action: "close-tab" }, threadRun);
    expect(sentBody(current)["params"]).toEqual({ action: "close-tab" });
  });

  it("closes the panel", async () => {
    const fetchMock = answer({ ok: true, content: "Closed the workspace panel beside the thread." });
    vi.stubGlobal("fetch", fetchMock);
    await workspacePanel.execute({ action: "close-panel" }, threadRun);
    expect(sentBody(fetchMock)["params"]).toEqual({ action: "close-panel" });
  });

  it("refuses an unknown action or section without calling claw-auth", async () => {
    const fetchMock = answer({ ok: true, content: "" });
    vi.stubGlobal("fetch", fetchMock);
    expect(await workspacePanel.execute({ action: "maximize" }, threadRun)).toContain("action must be one of");
    expect(await workspacePanel.execute({ action: "section", section: "settings" }, threadRun)).toContain(
      "section must be one of",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("points to the panel itself when it can't reach claw-auth", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 502 })));
    const result = await workspacePanel.execute({ action: "home" }, threadRun);
    expect(result).toContain("panel's tab bar");
  });
});
