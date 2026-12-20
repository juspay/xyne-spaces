/**
 * Local harness devices and the runs queued to them. A device acts for the person who registered
 * it (routes/local-harness.ts requireDevice enters as them); a run is reached only through the
 * device it was routed to.
 *
 *   device      a device the person registered
 *   deviceRun   a run of the calling device (its bearer token), for the device's person
 */
import type { Request } from "express";
import { prisma } from "../../db.js";
import { localHarnessRepository } from "../../repositories/localHarnessRepository.js";
import { isPerson, type Principal } from "../principal.js";

export async function device(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  return !!(await prisma.localHarnessDevice.findFirst({ where: { id, userId: { in: [...p.ids] } }, select: { id: true } }));
}

export async function deviceRun(p: Principal, runId: string, req: Request): Promise<boolean> {
  const caller = req.localHarnessDevice;
  if (!isPerson(p) || !caller || !p.ids.includes(caller.userId)) return false;
  return !!(await localHarnessRepository.findOwnedRun(runId, caller).catch(() => null));
}
