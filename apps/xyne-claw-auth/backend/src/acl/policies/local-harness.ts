/**
 * Local harness: a person's own computers (devices) that run agent work, and the runs sent to them.
 *
 *   guard({ who: ["user"], params: { runId: harness.deviceRun } })
 *   → deviceRun(p, "run-1", req)   was this run sent to the device that is calling?
 *
 * A device calls with its own token, and acts as the person who registered it (requireDevice in
 * routes/local-harness.ts).
 */
import type { Request } from "express";
import { prisma } from "../../db.js";
import { localHarnessRepository } from "../../repositories/localHarnessRepository.js";
import { isPerson, type Principal } from "../principal.js";

/** Did they register this device? */
export async function device(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  return !!(await prisma.localHarnessDevice.findFirst({ where: { id, userId: { in: [...p.ids] } }, select: { id: true } }));
}

/** Was this run sent to the calling device? Another device of the same person is refused too. */
export async function deviceRun(p: Principal, runId: string, req: Request): Promise<boolean> {
  const caller = req.localHarnessDevice;
  if (!isPerson(p) || !caller || !p.ids.includes(caller.userId)) return false;
  return !!(await localHarnessRepository.findOwnedRun(runId, caller).catch(() => null));
}
