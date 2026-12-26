import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAIN_RETRY_ACTION_ID, cardClickStartsRun } from "xyne-claw-shared";
import { noRunAlive } from "../lib/brain-card.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(here, "./flow-action.ts"), "utf8");
const branch = src.slice(src.indexOf('if (actionType === "brain-build")'), src.indexOf("// ── 4. Start /goal autonomous loop"));

// The brain card's Build all (lib/brain-card.ts): it starts the brain-builder run as the person
// who clicked, so the order of the checks before the run matters.
describe("flow-action brain-build", () => {
  it("is a run-starting click, so it is refused without the browser's signature", () => {
    expect(cardClickStartsRun("brain-build", "brain-build-run")).toBe(true);
    expect(cardClickStartsRun("brain-build", "anything-else")).toBe(false);
  });

  it("checks the card (HMAC, workspace, owner) before anything else", () => {
    expect(branch).toBeTruthy();
    const check = branch.indexOf("checkBrainBuildClick(");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(branch.indexOf("tryAcquireSlot("));
    expect(branch).toContain("workspaceId: clickWorkspaceId");
  });

  it("runs as the clicker, with the token Spaces minted for the click kept before the run starts", () => {
    expect(branch).toContain('res.locals["clawUserToken"]');
    const remember = branch.indexOf("rememberRunClawUserToken(runSessionId, clawUserToken)");
    const start = branch.indexOf("runFor(dispatchPayload");
    expect(remember).toBeGreaterThan(-1);
    expect(remember).toBeLessThan(start);
    expect(branch).toContain("sessionId: runSessionId");
    expect(branch).toContain("userId: callerUserId");
    expect(branch).toContain("browser: cardRun");
  });

  it("keeps the session before the run starts, without its text, and in full once it has", () => {
    const start = branch.indexOf("runFor(dispatchPayload");
    const before = branch.indexOf('setSession(runSessionId, { ...sessionContext, task: "" })');
    expect(before).toBeGreaterThan(-1);
    expect(before).toBeLessThan(start);
    expect(branch.indexOf("setSession(run.sessionId, sessionContext).catch(")).toBeGreaterThan(start);
  });

  it("gives the slot and the build record back when anything before or in the start throws", () => {
    const start = branch.indexOf("const start = async () => {");
    const caught = branch.indexOf("await start().catch(");
    expect(start).toBeGreaterThan(-1);
    for (const step of ["markBrainBuildStarting(runSessionId)", "rememberBrainBuildRun(brainConversationId", 'task: "" })', "runFor(dispatchPayload"]) {
      expect(branch.indexOf(step)).toBeGreaterThan(start);
      expect(branch.indexOf(step)).toBeLessThan(caught);
    }
    const failed = branch.slice(caught);
    expect(failed.indexOf("drainNextQueued(brainConversationId, brainAgent.slug, slotToken)")).toBeGreaterThan(-1);
    expect(failed.indexOf("forgetUnstartedBrainBuild(")).toBeLessThan(failed.indexOf("keepBrainBuildApproval("));
  });

  it("starts only the brain-builder agent the click came to, in the card's own conversation", () => {
    expect(branch).toContain("findAgentForFlow(BRAIN_BUILDER_AGENT_SLUG, clickAppId, clickOrg())");
    expect(branch).toContain("brainAgent.slug !== BRAIN_BUILDER_AGENT_SLUG");
    expect(branch).toContain("conversationId: brainConversationId");
  });

  it("starts each build in a fresh session of its own (no chat history carried between builds)", () => {
    expect(branch).toContain("piSessionConversationId: `${brainConversationId}__build__${runSessionId}`");
  });

  it("Stop ends the build itself only when no run is alive, never after a cancel that failed", () => {
    expect(branch).toContain("noRunAlive(stopped) ? await endDeadBrainBuild(");
    expect(noRunAlive({ stopped: 0, cleaned: 0, hadRunningRows: false })).toBe(true);
    expect(noRunAlive({ stopped: 0, cleaned: 1, hadRunningRows: true })).toBe(true);
    expect(noRunAlive({ stopped: 1, cleaned: 0, hadRunningRows: true })).toBe(false);
    expect(noRunAlive({ stopped: 0, cleaned: 0, hadRunningRows: true })).toBe(false);
  });

  it("a Stop is remembered before runs are cancelled, and checked once a click's run has started", () => {
    expect(branch.indexOf("requestBrainStop(conversationId)")).toBeLessThan(branch.indexOf("reconcileStoppedRuns(conversationId"));
    expect(branch.indexOf("clearBrainStopRequest(")).toBeLessThan(branch.indexOf("runFor(dispatchPayload"));
    expect(branch.indexOf("brainBuildStarted(brainConversationId")).toBeGreaterThan(branch.indexOf("registerRunRecovery("));
  });

  it("Try again starts nothing: it is answered before a run could start, and needs no signature", () => {
    expect(cardClickStartsRun("brain-build", BRAIN_RETRY_ACTION_ID)).toBe(false);
    expect(branch.indexOf("retryGivenUpSources(")).toBeGreaterThan(branch.indexOf("checkBrainBuildClick("));
  });

  it("drops the build's record when its run did not start, so the card is not left on Building", () => {
    const failed = branch.slice(branch.indexOf("if (!run.ok)"));
    expect(failed.indexOf("forgetUnstartedBrainBuild(brainConversationId, runSessionId)")).toBeGreaterThan(-1);
    expect(failed.indexOf("forgetUnstartedBrainBuild(")).toBeLessThan(failed.indexOf("Could not start the build"));
  });

  it("leaves the card in place (a later change updates its counts)", () => {
    expect(branch).not.toContain("replaceFlowCardWithText(");
    expect(branch).not.toContain("close_screen");
  });
});
