import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Structural guards for the Spaces progress pill.
 *
 * The stuck-spinner bug (prod 2026-09-28) was not a logic error inside one
 * function — it was a MISSING CALL on a code path nobody had connected. Unit
 * tests cannot catch that: the code they would exercise does not exist. So
 * these assert over the source, the same technique
 * queue/run-recovery-experiment.test.ts uses for its dispatch-payload spread.
 *
 * Each `it` pins one invariant that, if broken, reproduces the original bug.
 */

const SRC = join(__dirname, "..");
const webhook = readFileSync(join(SRC, "routes/webhook.ts"), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

describe("agentProgress emits are funnelled through one module", () => {
  it("has no direct /chat/agentProgress call outside surfaces/spaces/agent-progress.ts", () => {
    // Every open-coded emit is a chance to forget sessionId — which is exactly
    // how all five original call sites came to omit it, silently disabling
    // Spaces-side straggler suppression.
    const offenders = walk(SRC)
      .filter((file) => !file.endsWith(join("surfaces", "spaces", "agent-progress.ts")))
      .filter((file) => readFileSync(file, "utf8").includes('"/chat/agentProgress"'))
      .map((file) => file.slice(SRC.length + 1));

    expect(offenders).toEqual([]);
  });

  it("requires sessionId on the progress target type", () => {
    const mod = readFileSync(join(SRC, "surfaces/spaces/agent-progress.ts"), "utf8");
    // Optional (`sessionId?:`) would let every existing caller compile while
    // quietly reopening the hole.
    expect(mod).toMatch(/interface AgentProgressTarget\s*\{[^}]*\bsessionId:\s*string;/s);
    expect(mod).not.toMatch(/\bsessionId\?:/);
  });
});

describe("every terminal path in /webhook/result clears the pill", () => {
  const resultHandler = (() => {
    const start = webhook.indexOf("const recoveryCallbackDisposition");
    const end = webhook.indexOf("// Persist the assistant response as a ChatMessage");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return webhook.slice(start, end);
  })();

  it("clears on the recovery 'stale' early return — the /stop path", () => {
    // A /stop-cancelled run reaches here: reconcileStoppedRuns kills recovery
    // first, so the run's own terminal callback classifies as stale. Returning
    // without clearing is what left the spinner up in the bug report.
    const staleBranch = resultHandler.slice(
      resultHandler.indexOf('=== "stale"'),
      resultHandler.indexOf('=== "stale"') + 900,
    );
    expect(staleBranch).toContain("clearSpacesAgentProgress");
    expect(staleBranch.indexOf("clearSpacesAgentProgress")).toBeLessThan(
      staleBranch.indexOf("return;"),
    );
  });

  it("clears on the non-completed early return — failed and cancelled runs", () => {
    const branch = resultHandler.slice(
      resultHandler.indexOf('payload.status !== "completed"'),
      resultHandler.indexOf('payload.status !== "completed"') + 700,
    );
    expect(branch).toContain("clearSpacesAgentProgress");
  });

  it("still clears on the completed path", () => {
    expect(webhook).toMatch(/USE_EPHEMERAL_PROGRESS\)\s*\{\s*void clearSpacesAgentProgress/);
  });

  it("clears at the source when /stop cancels a run", () => {
    // Belt-and-braces: a cancel can kill the run before it posts back at all,
    // so the stop path must not depend on a terminal callback arriving.
    const reconcile = webhook.slice(
      webhook.indexOf("async function reconcileStoppedRuns"),
      webhook.indexOf("// ── Mid-run message queue helpers"),
    );
    expect(reconcile).toContain("clearSpacesAgentProgress");
  });
});

describe("notice copy", () => {
  /**
   * Pictographic emoji only. Text glyphs that carry structure rather than
   * decoration — ✓ ✗ ☑ ☐ ★ in tables and checklists — are deliberately in
   * scope for keeping: they are typography, not tone.
   */
  const PICTOGRAPHIC = /["`]\s*[\u{1F300}-\u{1FAFF}]/u;

  /**
   * Emoji as DATA, not as voice. These do not write emoji INTO a sentence —
   * the emoji IS the payload (the reaction the bot adds to a message, or a
   * rendering of the reactions users left), so stripping them would delete a
   * feature rather than tidy a string.
   */
  const EMOJI_IS_DATA = [
    "mcp/servers/xyne-spaces-tools.ts", // renders users' reactions back as text
    "surfaces/messaging/ack.ts",        // the ack reaction chosen per message
    "surfaces/messaging/const.ts",      // the default ack reaction
  ];

  /** The same emoji written as an escape — `"\u{1F6D1} Stopped"` — renders
   *  identically, so the guard has to read both spellings. */
  const ESCAPED = /["`]\s*\\u\{1F[0-9A-Fa-f]{3}\}/;

  it("opens no thread message with a decorative emoji", () => {
    const offenders = walk(SRC)
      .map((file) => file.slice(SRC.length + 1))
      .filter((rel) => !EMOJI_IS_DATA.includes(rel))
      .filter((rel) => {
        const body = readFileSync(join(SRC, rel), "utf8");
        return PICTOGRAPHIC.test(body) || ESCAPED.test(body);
      });

    expect(offenders).toEqual([]);
  });

  it("catches an emoji written as an escape sequence", () => {
    expect(ESCAPED.test('notice("\\u{1F6D1} Stopped.")')).toBe(true);
    expect(ESCAPED.test('notice("Stopped.")')).toBe(false);
  });

  it("still allows structural text glyphs", () => {
    // Guards the guard: if someone widens the pattern to all symbols, the
    // status tables and checklists lose their marks.
    expect(PICTOGRAPHIC.test('"✓ done"')).toBe(false);
    expect(PICTOGRAPHIC.test('"☑ item"')).toBe(false);
    expect(PICTOGRAPHIC.test('"★ rating"')).toBe(false);
    expect(PICTOGRAPHIC.test('"🛑 Stopped"')).toBe(true);
    expect(PICTOGRAPHIC.test('"🖥️ Live preview"')).toBe(true);
  });
});

describe("/webhook/progress sandbox preview records sandbox ownership", () => {
  const previewBranch = (() => {
    const start = webhook.indexOf("if (sandboxPreviewUrl && sandboxId) {");
    expect(start).toBeGreaterThan(-1);
    return webhook.slice(start, start + 6000);
  })();

  it("writes the ConversationArtifact owner row the sandbox router's access check reads", () => {
    expect(previewBranch).toContain("ingestSandboxPreviewSignals(");
  });

  it("records ownership before the responseMode early return", () => {
    const ingest = previewBranch.indexOf("ingestSandboxPreviewSignals(");
    const modeReturn = previewBranch.indexOf('ctx.responseMode !== "conversation"');
    expect(modeReturn).toBeGreaterThan(-1);
    expect(ingest).toBeLessThan(modeReturn);
  });

  it("honours agent.config.hideLivePreview only after the ownership row is recorded", () => {
    const ingest = previewBranch.indexOf("ingestSandboxPreviewSignals(");
    const optOut = previewBranch.indexOf("isLivePreviewMessageHidden(");
    const post = previewBranch.indexOf("postAgentMessage(");
    expect(optOut).toBeGreaterThan(ingest);
    expect(optOut).toBeLessThan(post);
    expect(webhook).toMatch(/hideLivePreview\?? === true/);
  });

  it("attributes the sandbox to the conversation and the user who started the run", () => {
    expect(previewBranch).toMatch(/conversationId:\s*ctx\.conversationId/);
    expect(previewBranch).toMatch(/userId:\s*ctx\.senderId/);
  });
});

describe("hideLivePreview survives a claw-minted sessionId (XYNE-66127)", () => {
  // Automation dispatch ids (`<exec>:step_N`) fail start-run's internal
  // sessionId check, so claw mints a UUID. /webhook/progress then misses the
  // Redis session and resolves ctx from the run-recovery record — which used to
  // carry no agentId, so the opt-out silently failed open.
  const recovery = readFileSync(join(SRC, "queue/run-recovery-worker.ts"), "utf8");
  const scheduler = readFileSync(join(SRC, "queue/scheduled-jobs-worker.ts"), "utf8");

  it("RecoverySessionContext carries the agent identity", () => {
    const iface = recovery.slice(recovery.indexOf("export interface RecoverySessionContext"));
    const body = iface.slice(0, iface.indexOf("\n}"));
    expect(body).toMatch(/\bagentId\?:/);
    expect(body).toMatch(/\bagentOrgId\?:/);
  });

  it("the automation route's recovery context sets agentId", () => {
    const start = webhook.indexOf("const recoveryCtx: RecoverySessionContext = {");
    expect(start).toBeGreaterThan(-1);
    const block = webhook.slice(start, webhook.indexOf("await registerRunRecovery(", start));
    expect(block).toMatch(/agentId:\s*agent\.id/);
  });

  it("the scheduler's recovery context sets agentId", () => {
    const start = scheduler.indexOf("const recoveryCtx: RecoverySessionContext = {");
    const block = scheduler.slice(start, scheduler.indexOf("await registerRunRecovery(", start));
    expect(block).toMatch(/agentId:\s*agentRow\.id/);
  });

  it("the opt-out check gets the whole ctx so it can fall back to org+slug", () => {
    expect(webhook).toContain("isLivePreviewMessageHidden(ctx, log)");
    expect(webhook).toMatch(/orgId_slug:\s*\{\s*orgId:\s*agentOrgId!/);
  });
});

describe("/webhook/progress sandbox preview failures are not silent (XYNE-66341)", () => {
  const previewBranch = (() => {
    const start = webhook.indexOf("if (sandboxPreviewUrl && sandboxId) {");
    expect(start).toBeGreaterThan(-1);
    return webhook.slice(start, start + 6000);
  })();

  it("marks the run announced only after the session context resolves", () => {
    const resolve = previewBranch.indexOf("resolveSessionContext(");
    const noCtx = previewBranch.indexOf("if (!ctx) {");
    const remember = previewBranch.indexOf("rememberAnnouncedPreview(sessionId)");
    expect(resolve).toBeGreaterThan(-1);
    expect(remember).toBeGreaterThan(noCtx);
    expect(noCtx).toBeGreaterThan(resolve);
  });

  it("logs when the session context is missing instead of returning silently", () => {
    const noCtx = previewBranch.slice(previewBranch.indexOf("if (!ctx) {"));
    expect(noCtx.slice(0, noCtx.indexOf("return;"))).toMatch(/clog\.warn\(/);
  });

  it("does not post the preview link when the ownership row was not recorded", () => {
    const guard = previewBranch.indexOf("if (!ingest.recorded) {");
    const link = previewBranch.indexOf('systemNote("**Live preview**")');
    expect(guard).toBeGreaterThan(-1);
    expect(link).toBeGreaterThan(guard);
    // the failure branch returns before the link is built
    const failureBranch = previewBranch.slice(previewBranch.lastIndexOf("if (!ingest.recorded) {", link), link);
    expect(failureBranch).toContain("return;");
  });
});

describe("signed-webhook mention dispatch — identity and the twin gate", () => {
  /** The run-start branch of handleWebhook, from the dispatch to the response. */
  function mentionDispatch(): string {
    const i = webhook.indexOf('kind: "spacesMention"');
    expect(i).toBeGreaterThan(-1);
    return webhook.slice(i - 1200, i + 900);
  }

  it("builds the actor from server-resolved values, never from the body", () => {
    const blob = mentionDispatch();
    // targetUserId is the run OWNER; clawSenderId is the canonicalised `sub`.
    expect(blob).toMatch(/userId:\s*targetUserId/);
    expect(blob).toMatch(/verifiedSenderId:\s*clawSenderId/);
    // payload.* is the request body — it must not be the source of either.
    expect(blob).not.toMatch(/userId:\s*payload\./);
    expect(blob).not.toMatch(/verifiedSenderId:\s*payload\./);
  });

  it("strips identity from the body handed to the boundary", () => {
    expect(mentionDispatch()).toMatch(/body:\s*stripIdentityFields\(/);
  });

  it("does not mutate the stored dispatchPayload", () => {
    // Three consumers still read userId/orgId out of it: the queued-twin
    // replay, the local-harness fallback, and /goal turn-0 persistence. The
    // stripped copy must be made at the call, not by editing the object.
    expect(webhook).toMatch(/dispatchPayload,\n\s+sessionContext:/);        // queued-twin store
    expect(webhook).toMatch(/serverFallbackBody:\s*dispatchPayload/);        // harness fallback
    expect(webhook).toMatch(/runPayload:\s*JSON\.parse\(JSON\.stringify\(dispatchPayload\)\)/); // goal start
    // and the payload itself still declares identity for them
    const decl = webhook.slice(webhook.indexOf("const dispatchPayload = {"));
    expect(decl.slice(0, 400)).toMatch(/userId:\s*targetUserId/);
    expect(decl.slice(0, 400)).toMatch(/orgId:\s*agent\.orgId/);
  });

  it("keeps the digital-twin gate on all three entry paths", () => {
    // USER_MENTIONED may only run as the MENTIONED user, and only for the twin
    // agent. The event token names the SENDER — it does not authorize this.
    const gates = webhook.match(
      /eventType === "USER_MENTIONED" && [\w.]+ !== "digital-twin"/g,
    ) ?? [];
    expect(gates).toHaveLength(3);
  });

  it("reports queue state back to Spaces", () => {
    // startRun surfaced queued/queuePosition; the boundary must forward them or
    // a busy conversation silently stops saying it queued the message.
    expect(mentionDispatch()).toMatch(/started\.queued/);
    expect(mentionDispatch()).toMatch(/started\.queuePosition/);
  });
});
