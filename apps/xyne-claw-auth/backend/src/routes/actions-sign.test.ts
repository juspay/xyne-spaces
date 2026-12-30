/** POST /:sessionId/actions/sign for our own write tools: what the approval card and its signature carry. */
import { randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { OWN_WRITE_TOOL_TEXT, OWN_WRITE_TOOL_UNAVAILABLE } from "xyne-claw-shared";

process.env["ENCRYPTION_KEY"] ??= randomBytes(32).toString("hex");

vi.mock("../db.js", async (original) => ({
  ...(await original<object>()),
  prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => null }) }),
}));

const { mcpRouter, verifyActionSignature } = (await import("./mcp.js")) as unknown as {
  mcpRouter: { stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> } }> };
  verifyActionSignature: (action: Record<string, unknown>, signature: string) => boolean;
};

const id = `r_${"a".repeat(24)}`;

async function sign(tool: string, params: Record<string, unknown>) {
  const handle = mcpRouter.stack.find((l) => l.route?.path === "/:sessionId/actions/sign")!.route!.stack.at(-1)!.handle;
  const out = { status: 200, body: {} as { success?: boolean; error?: string; data?: Record<string, unknown> } };
  const res = { locals: {}, status: (s: number) => ((out.status = s), res), json: (b: typeof out.body) => ((out.body = b), res) } as unknown as Response;
  await handle({ params: { sessionId: "s1" }, session: { userId: "user-1", agentSlug: "helper" }, body: { serverType: "agent-tools", tool, params } } as unknown as Request, res, () => undefined);
  return out;
}

describe("signing one of our own write tools", () => {
  it("signs the call with its free text as the card carries it", async () => {
    const { status, body } = await sign("update-agent", { slug: "triage", description: `⟦ref:${id}⟧` });
    expect([status, body.error]).toEqual([200, undefined]);
    const { signature, ...action } = body.data!;
    expect(action["params"]).toEqual({ slug: "triage", description: `sealed:${id}` });
    expect(verifyActionSignature(action, signature as string)).toBe(true);
  });

  it("signs a call that has names and ids only", async () => {
    expect((await sign("update-agent", { slug: "triage", tools: ["web-search"] })).status).toBe(200);
  });

  it.each(Object.keys(OWN_WRITE_TOOL_TEXT).filter((t) => t !== "propose-agent" && t !== "update-skill"))("refuses %s while its free text isn't sealed", async (tool) => {
    const field = OWN_WRITE_TOOL_TEXT[tool]![0]!.slice(1);
    expect(await sign(tool, { slug: "triage", [field]: "readable" })).toEqual({ status: 400, body: { success: false, error: OWN_WRITE_TOOL_UNAVAILABLE } });
  });
});
