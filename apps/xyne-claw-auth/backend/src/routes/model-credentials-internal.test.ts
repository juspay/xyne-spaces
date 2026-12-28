import type { NextFunction, Request, Response } from "express";
import { expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rowWriter: vi.fn() }));
vi.mock("../lib/model-credential-rows.js", () => ({ rowWriter: m.rowWriter }));
vi.mock("../lib/service-assertion.js", () => ({ requireDataPlaneSave: (_req: Request, _res: Response, next: NextFunction) => next() }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: Request, _res: Response, next: NextFunction) => next() }));

const { modelCredentialsInternalRouter } = await import("./model-credentials-internal.js");

it.each([
  ["written", async () => true, 200],
  ["another's by now", async () => false, 404],
  ["no such row", null, 404],
])("tells the data plane whether the refreshed key was kept: %s", async (_what, write, status) => {
  m.rowWriter.mockResolvedValue(write);
  const layers = (modelCredentialsInternalRouter as unknown as { stack: Array<{ route: { stack: Array<{ handle: (req: Request, res: Response) => Promise<void> }> } }> }).stack;
  let said = 200;
  const res = { status: (code: number) => ((said = code), res), json: () => res };
  await layers[0]!.route.stack.at(-1)!.handle({ body: { scope: { org: "o", sub: "u", path: "creds/shared/s" }, ciphertext: "ct", facts: {} } } as Request, res as unknown as Response);
  expect(said).toBe(status);
});
