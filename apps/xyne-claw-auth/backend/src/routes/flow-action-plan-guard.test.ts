import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const flowActionSrc = readFileSync(resolve(here, "./flow-action.ts"), "utf8");
const webhookSrc = readFileSync(resolve(here, "./webhook.ts"), "utf8");

// Regression pin for the 2026-08-19 "App backend error 409" incident: the
// plan-approval staleness guard (introduced in the 2026-08-18 sync) required
// priorCtx.pendingPlan — a field Turn-1 NEVER writes for a non-trivial plan
// (webhook.ts /result stores only { ...ctx, planMessageId }; pendingPlan is
// first written when Turn 2 is dispatched). Every Approve/Reject click on a
// proposed plan card therefore 409'd as "stale or missing server plan".
//
// The guard was subsequently rebuilt on the durable AgentWidgetBinding row so a
// plan stays approvable after the 24h Redis TTL. That moved WHICH server record
// pins the card, so the assertions below track the records that exist now —
// the incident itself is still pinned by the first test.

describe("plan-approval staleness guard", () => {
  const guard = flowActionSrc.slice(
    flowActionSrc.indexOf("A plan action must target the exact outstanding server-created card"),
    flowActionSrc.indexOf("const planAgentSlug"),
  );

  it("does not require ctx.pendingPlan, which Turn-1 never writes", () => {
    expect(guard).not.toContain("priorCtx.pendingPlan");
  });

  it("still pins the exact card on the server's own records", () => {
    // Anti-substitution: a click whose messageId doesn't match the live
    // active-card record is a superseded card and must be refused.
    expect(guard).toContain("activePlan.messageId !== messageId");
    // The durable row is the authority on liveness — superseded / already
    // approved / already rejected can never be re-actioned.
    expect(guard).toContain('planBinding.status !== "proposed"');
    // And the todos the dispatch trusts must actually exist on a server record.
    expect(guard).toContain("activePlan?.todos?.length");
    expect(guard).toContain("bindingData");
  });

  it("does NOT gate on the 24h session, so a plan stays approvable for days", () => {
    // The SessionContext (and its planMessageId) expires with Redis while the
    // card in the thread does not. Requiring either here is what made an old
    // but perfectly valid plan card un-approvable — the durable binding carries
    // the routing and the plan owner instead. Re-adding either of these
    // re-breaks approval after 24h.
    expect(guard).not.toContain("priorCtx.planMessageId !== messageId");
    expect(guard).not.toContain("!priorCtx ||");
  });

  it("matches Turn-1's actual writes: planMessageId-only session AND a durable binding", () => {
    // If someone later makes Turn-1 persist pendingPlan, this documents the
    // current contract they're changing: the proposed-plan /result write is
    // planMessageId-only.
    expect(webhookSrc).toContain("await setSession(sessionId, { ...ctx, planMessageId }).catch(() => {});");
    // Durability rests entirely on this write — without it the guard silently
    // degrades back to Redis-only, 24h-lifetime approval.
    expect(webhookSrc).toContain("await upsertPlanBinding({");
  });
});


// ── Stale schedule-approval card ─────────────────────────────────────────────
//
// Scheduled jobs were switched off on 2026-11-12 but this card kept enqueueing,
// so approving one answered "Scheduled." for a job that could never fire. The
// feature has since been retired outright — worker, queue and router are gone —
// so the card has no enqueue path at all, which is what these pin. Source-text
// assertions for the same reason as the suite above: handleFlowAction has no
// runtime harness here.
describe("schedule-approval card after the scheduled-jobs retirement", () => {
  const approval = flowActionSrc.slice(
    flowActionSrc.indexOf('actionId === "schedule-approve"'),
    flowActionSrc.indexOf("// ── 3. User question answer"),
  );

  // The worker, queue and router are gone, so there is no enqueue path at all —
  // the card cannot arm a job even by accident. Previously this branch answered
  // "Scheduled." for a job that could never fire.
  it("has no enqueue path left to call", () => {
    expect(flowActionSrc).not.toContain("enqueueDelayedJob");
    expect(flowActionSrc).not.toContain("enqueueCronJob");
    expect(flowActionSrc).not.toContain("scheduled-jobs-queue");
  });

  it("tells the user the job was NOT scheduled", () => {
    expect(approval).toContain("Scheduled jobs are turned off, so this job was not scheduled.");
    expect(approval).toContain("**Scheduled jobs are turned off — this job was not scheduled.**");
  });

  it("never claims success", () => {
    expect(approval).not.toContain("✓ Scheduled.");
    expect(approval).not.toContain("now scheduled to post to the channel");
  });

  it("leaves the row at pending_approval — it never arms one", () => {
    expect(approval).not.toContain('status: "active"');
  });

  it("still cancels on decline, which is unrelated to the retirement", () => {
    const decline = flowActionSrc.slice(
      flowActionSrc.indexOf('actionId === "schedule-decline"'),
      flowActionSrc.indexOf('actionId === "schedule-approve"'),
    );
    expect(decline).toContain('status: "cancelled"');
    expect(decline).toContain("Channel post declined");
  });
});
