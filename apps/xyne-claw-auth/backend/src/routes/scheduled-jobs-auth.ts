/**
 * Authorization for scheduled-job control actions (pause / resume / cancel).
 *
 * Extracted into its own module (no prisma / BullMQ / Redis imports) so the
 * authorization decision can be unit-tested in isolation without spinning up
 * queue connections or a database.
 *
 * Two caller shapes are supported:
 *   1. Browser session — identified via `getRequesterId` (x-user-id). Owner or
 *      an agent admin of the job's org may act; with `ownerOnly` (editing the
 *      job's content or resuming it, both of which make it run as the owner)
 *      only the owner may.
 *   2. A running agent's tool — the run's token made its user the requester and
 *      set req.session (requireAgentRun, scheduled-jobs.ts). It may act only on
 *      its own user's jobs of its own agent; when the runtime passes
 *      `currentScheduledJobId` (the schedule that triggered the current turn),
 *      only on that job, so a model cannot target a sibling schedule by
 *      supplying an arbitrary `:id` in the URL.
 */

import type { Request } from "express";
import { getRequesterId, isAgentAdmin } from "../middleware/agent-acl.js";
import { matchesAuthenticatedUserId } from "../middleware/pin-user-id-param.js";

export type ScheduledJobControlAuthResult =
  | { ok: true; actorUserId: string }
  | { ok: false; status: number; error: string };

export async function assertCanControlScheduledJob(
  req: Request,
  row: { id: string; userId: string; agentSlug: string; orgId: string },
  opts: { ownerOnly?: boolean } = {},
): Promise<ScheduledJobControlAuthResult> {
  const requesterId = getRequesterId(req);
  if (!requesterId) return { ok: false, status: 401, error: "Authentication required" };
  if (!req.session) {
    // The job row may be keyed by either verified id form of the owner
    // (canonical Claw id or the workspace's raw Spaces id) — match both.
    if (
      matchesAuthenticatedUserId(req, row.userId) ||
      (!opts.ownerOnly && (await isAgentAdmin(requesterId, row.orgId)))
    ) {
      return { ok: true, actorUserId: requesterId };
    }
    return { ok: false, status: 404, error: "Not found" };
  }

  // A running agent's tool: its own user's jobs of its own agent only, never an admin's reach.
  if (
    !matchesAuthenticatedUserId(req, row.userId) ||
    row.agentSlug !== req.session.agentSlug
  ) {
    return { ok: false, status: 404, error: "Not found" };
  }

  // Defense in depth against a compromised/confused runtime: a scheduled run
  // is only ever entitled to control the job it is running from. When the
  // runtime supplies currentScheduledJobId (the job that triggered this turn),
  // clamp the action to that job so a model cannot target a *sibling* schedule
  // of the same owner+agent by passing an arbitrary :id in the URL. If the
  // runtime does not supply it (e.g. an interactive, non-scheduled agent run),
  // the owner+agent match above still applies.
  const body = req.body as { currentScheduledJobId?: string };
  const currentScheduledJobId =
    typeof body.currentScheduledJobId === "string"
      ? body.currentScheduledJobId.trim()
      : "";
  if (currentScheduledJobId && currentScheduledJobId !== row.id) {
    return {
      ok: false,
      status: 403,
      error: "A scheduled run may only control its own job",
    };
  }
  return { ok: true, actorUserId: requesterId };
}
