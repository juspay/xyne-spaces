import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const openInThreadPanel = vi.hoisted(() => vi.fn(async () => ({ ok: true, content: "opened" })));
const setThreadAgentThreadsPreference = vi.hoisted(() => vi.fn(async () => ({ ok: true, content: "shown" })));
const controlThreadPanel = vi.hoisted(() => vi.fn(async () => ({ ok: true, content: "changed" })));

vi.mock("../lib/panel-focus.js", () => ({
  OPEN_IN_PANEL_TOOL: "open-in-panel",
  SHOW_AGENT_THREADS_TOOL: "show-agent-threads",
  WORKSPACE_PANEL_TOOL: "workspace-panel",
  openInThreadPanel,
  setThreadAgentThreadsPreference,
  controlThreadPanel,
}));

const { panelInternalRouter } = await import("./panel-internal.js");

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } };
const layer = (panelInternalRouter as unknown as { stack: Layer[] }).stack.find(
  (l) => l.route?.path === "/call" && l.route?.methods["post"],
);
const handler = layer!.route!.stack.at(-1)!.handle as (req: Request, res: Response) => Promise<void>;

async function call(body: unknown, session: Record<string, unknown> | undefined = { userId: "u1", sessionId: "s1" }) {
  let status = 200;
  let payload: unknown;
  const res = {
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (value: unknown) => {
      payload = value;
      return res;
    },
  } as unknown as Response;
  await handler({ body, session } as unknown as Request, res);
  return { status, payload };
}

beforeEach(() => {
  openInThreadPanel.mockClear();
  setThreadAgentThreadsPreference.mockClear();
  controlThreadPanel.mockClear();
});

describe("POST /internal/panel/call", () => {
  it("runs each of the three panel tools for the run's own user and session, not the body's", async () => {
    const opened = await call({ toolName: "open-in-panel", params: { url: "https://example.com" }, userId: "other", sessionId: "other" });
    expect(opened).toEqual({ status: 200, payload: { success: true, data: { ok: true, content: "opened" } } });
    expect(openInThreadPanel).toHaveBeenCalledWith({ userId: "u1", sessionId: "s1", args: { url: "https://example.com" } });

    await call({ toolName: "show-agent-threads", params: { show: true } });
    expect(setThreadAgentThreadsPreference).toHaveBeenCalledWith({ userId: "u1", sessionId: "s1", args: { show: true } });

    await call({ toolName: "workspace-panel", params: { action: "home" } });
    expect(controlThreadPanel).toHaveBeenCalledWith({ userId: "u1", sessionId: "s1", args: { action: "home" } });
  });

  it("refuses any other tool, so app control and the desktop browser stay unreachable", async () => {
    for (const toolName of ["app-click", "app-navigate", "open-url", "page-click", "constructor", "__proto__", "toString", "hasOwnProperty", "", undefined, 7]) {
      expect(await call({ toolName, params: {} })).toEqual({ status: 400, payload: { success: false, error: "Unknown panel tool" } });
    }
    expect(openInThreadPanel).not.toHaveBeenCalled();
  });

  it("refuses a call with no run user", async () => {
    expect((await call({ toolName: "open-in-panel", params: { panel: true } }, {})).status).toBe(400);
    expect(openInThreadPanel).not.toHaveBeenCalled();
  });

  it("refuses oversized arguments", async () => {
    const result = await call({ toolName: "open-in-panel", params: { url: `https://example.com/${"a".repeat(5000)}` } });
    expect(result.status).toBe(413);
    expect(openInThreadPanel).not.toHaveBeenCalled();
  });

  it("treats non-object params as empty", async () => {
    await call({ toolName: "workspace-panel", params: ["home"] });
    expect(controlThreadPanel).toHaveBeenCalledWith({ userId: "u1", sessionId: "s1", args: {} });
  });
});
