import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { runAs, type Principal } from "../acl/principal.js";

const createAgentQueueError = vi.hoisted(() => vi.fn());
const createAgentNotGranted = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../lib/agent-draft-card.js", () => ({ createAgentQueueError, createAgentNotGranted }));

const { agentCreateCheckRouter } = await import("./agent-create-check.js");

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } };
const layer = (agentCreateCheckRouter as unknown as { stack: Layer[] }).stack.find(
  (l) => l.route?.path === "/check" && l.route?.methods["post"],
);
const stack = layer!.route!.stack;
const gate = stack[0]!.handle as (req: Request, res: Response, next: () => void) => Promise<void>;
const handler = stack.at(-1)!.handle as (req: Request, res: Response) => Promise<void>;

const RUN: Principal = { kind: "run", userId: "u1", ids: ["u1"], orgId: "org-1", sessionId: "s-1", agentSlug: "helper" };

async function check(body: unknown, as: Principal = RUN): Promise<unknown> {
  let payload: unknown;
  const res = { json: (value: unknown) => { payload = value; return res; } } as unknown as Response;
  await runAs(as, () => handler({ body } as Request, res));
  return payload;
}

describe("POST /internal/agent-create/check", () => {
  beforeEach(() => {
    createAgentQueueError.mockReset();
    createAgentNotGranted.mockReset();
  });

  it("checks the draft for the run's own user and org, whatever the body names", async () => {
    createAgentQueueError.mockResolvedValue("An agent called **Cricket Scores** already exists here.");

    expect(await check({ userId: "someone-else", params: { name: "Cricket Scores" } })).toEqual({
      success: true,
      known: true,
      error: "An agent called **Cricket Scores** already exists here.",
      notGranted: [],
    });
    expect(createAgentQueueError).toHaveBeenCalledWith({ name: "Cricket Scores" }, "org-1");
    expect(createAgentNotGranted).not.toHaveBeenCalled();
  });

  it("allows a free name and reports tools that do not exist", async () => {
    createAgentQueueError.mockResolvedValue(null);
    createAgentNotGranted.mockResolvedValue(["sandbox-run-command"]);

    expect(await check({ userId: "someone-else", params: { name: "Web Scraper" } })).toEqual({
      success: true,
      known: true,
      error: null,
      notGranted: ["sandbox-run-command"],
    });
    expect(createAgentNotGranted).toHaveBeenCalledWith({ name: "Web Scraper" }, "org-1", "u1");
  });

  it("fails open when the run has no org, params are missing, or the check throws", async () => {
    const unknown = { success: true, known: false, error: null, notGranted: [] };
    const noOrg = { ...RUN, orgId: undefined } as Principal;
    expect(await check({ params: {} }, noOrg)).toEqual(unknown);
    expect(await check({ params: ["x"] })).toEqual(unknown);

    createAgentQueueError.mockRejectedValue(new Error("db down"));
    expect(await check({ params: {} })).toEqual(unknown);
  });

  it("is a run's: a signed-in person or a service alone is refused before the handler", async () => {
    const callers: Principal[] = [
      { kind: "user", userId: "u1", ids: ["u1"], orgId: "org-1" },
      { kind: "service", name: "xyne-spaces" },
      { kind: "service", name: "xyne-claw" },
      RUN,
    ];
    for (const p of callers) {
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
      const next = vi.fn();
      await runAs(p, () => gate({ params: {}, query: {}, body: {} } as unknown as Request, res as unknown as Response, next));
      expect(next).toHaveBeenCalledTimes(p === RUN ? 1 : 0);
    }
  });
});
