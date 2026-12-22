import { describe, it, expect } from "vitest";
import { BRAIN_RETRY_ACTION_ID, BRAIN_STOP_ACTION_ID, brainBuildCardText, brainCardContent, buildBrainBuildFlow } from "./builder.js";
import { cardClickStartsRun } from "./card-runs.js";

const signed = { ownerUserId: "su-1", workspaceId: "ws-1", channelId: "dm-1", conversationId: "conv-1", signature: "sig" };
const buttons = (f: ReturnType<typeof buildBrainBuildFlow>) => f.components.filter((c) => c.type === "button");

describe("brain card", () => {
  it("says counts only", () => {
    expect(brainBuildCardText(3, 2)).toBe("3 calls and 2 files are waiting for your brain.");
    expect(brainBuildCardText(1, 0)).toBe("1 call is waiting for your brain.");
    expect(brainBuildCardText(0, 1)).toBe("1 file is waiting for your brain.");
    expect(brainBuildCardText(0, 4)).toBe("4 files are waiting for your brain.");
    expect(brainBuildCardText(0, 0)).toBe("Your brain is up to date.");
  });

  it("offers Build all only on a signed card with something waiting", () => {
    const card = buildBrainBuildFlow({ calls: 3, files: 2, signed });
    const actions = buttons(card).map((c) => ((c.props as Record<string, unknown>)["action"] as Record<string, unknown>)["actionId"]);
    expect(actions).toEqual(["brain-build-run"]);
    expect(card.data).toMatchObject({ actionType: "brain-build", ...signed });
    expect(buttons(buildBrainBuildFlow({ calls: 3, files: 2 }))).toEqual([]);
    expect(buttons(buildBrainBuildFlow({ calls: 0, files: 0, signed }))).toEqual([]);
  });

  it("its Build all starts a run (the browser signs it); nothing else on it does", () => {
    expect(cardClickStartsRun("brain-build", "brain-build-run")).toBe(true);
    expect(cardClickStartsRun("brain-build", "dismiss")).toBe(false);
  });
});

describe("brain card states", () => {
  const content = (state: Parameters<typeof brainCardContent>[0]) => brainCardContent(state);

  it("building: progress per item, the current step, the whole brain's progress, and Stop", () => {
    const card = content({
      calls: 0,
      files: 0,
      building: [
        { name: "notes.md", state: "done" },
        { name: "Call · 16 Dec 14:00", state: "building" },
        { name: "plan.md", state: "failed", error: "empty file" },
      ],
      activity: "writing pages",
      progress: { done: 23, total: 263 },
      etaSeconds: 9 * 3600,
    });
    expect(card.lines).toEqual([
      "**⏳ Building your brain… 2 of 3 in this batch · writing pages**",
      "23 of 263 sources built · about 9 h left",
      "✓ notes.md",
      "⏳ Call · 16 Dec 14:00",
      "✗ plan.md: empty file",
    ]);
    expect(card.button).toBeUndefined();
    expect(card.stop).toBe(true);
  });

  it("between batches: still building, with Stop, never Build all", () => {
    const card = content({ calls: 1, files: 240, continuing: true, progress: { done: 23, total: 263 }, etaSeconds: 25 * 60 });
    expect(card.lines).toEqual(["**⏳ Building your brain…**", "23 of 263 sources built · about 25 min left"]);
    expect(card.button).toBeUndefined();
    expect(card.stop).toBe(true);
  });

  it("waiting: names three items and counts the rest", () => {
    const card = content({ calls: 0, files: 5, waitingNames: ["a.md", "b.md", "c.md", "d.md"] });
    expect(card.lines).toEqual(["**5 files are waiting for your brain.**", "• a.md", "• b.md", "• c.md", "…and 2 more"]);
  });

  it("the flow has Stop (no run signature) while building and Build all otherwise", () => {
    const actions = (f: ReturnType<typeof buildBrainBuildFlow>) =>
      buttons(f).map((c) => (c.props as { action: { actionId: string } }).action.actionId);
    expect(actions(buildBrainBuildFlow({ calls: 0, files: 2, continuing: true, signed }))).toEqual([BRAIN_STOP_ACTION_ID]);
    expect(actions(buildBrainBuildFlow({ calls: 0, files: 2, signed }))).toEqual(["brain-build-run"]);
    expect(cardClickStartsRun("brain-build", BRAIN_STOP_ACTION_ID)).toBe(false);
  });

  it("between batches: names what comes next", () => {
    const card = content({ calls: 0, files: 5, waitingNames: ["a.md", "b.md"], continuing: true });
    expect(card.lines).toEqual(["**⏳ Building your brain…**", "Next: a.md and 4 more"]);
  });

  it("given up: offers Try again beside the build button, never while building", () => {
    const actions = (f: ReturnType<typeof buildBrainBuildFlow>) =>
      buttons(f).map((c) => (c.props as { action: { actionId: string } }).action.actionId);
    const gaveUp = [{ name: "big.md", error: "too long" }];
    expect(actions(buildBrainBuildFlow({ calls: 0, files: 0, gaveUp, signed }))).toEqual([BRAIN_RETRY_ACTION_ID]);
    expect(actions(buildBrainBuildFlow({ calls: 0, files: 2, gaveUp, signed }))).toEqual(["brain-build-run", BRAIN_RETRY_ACTION_ID]);
    expect(actions(buildBrainBuildFlow({ calls: 0, files: 2, gaveUp, continuing: true, signed }))).toEqual([BRAIN_STOP_ACTION_ID]);
    expect(actions(buildBrainBuildFlow({ calls: 0, files: 0, gaveUp }))).toEqual([]);
  });

  it("stopped: says so and offers Continue", () => {
    const card = content({ calls: 1, files: 2, lastRun: { built: 3, failed: [], stopped: true, pagesCreated: 2, pagesUpdated: 1 } });
    expect(card.lines[0]).toContain("The last build stopped before finishing");
    expect(card.button).toBe("Continue");
  });

  it("partly failed: lists the failures and offers Retry", () => {
    const card = content({
      calls: 0,
      files: 1,
      lastRun: { built: 5, failed: [{ name: "plan.md", state: "failed", error: "empty file" }], stopped: false, pagesCreated: 4, pagesUpdated: 3 },
    });
    expect(card.lines).toEqual(["**5 sources built, 1 failed**", "✗ plan.md: empty file"]);
    expect(card.button).toBe("Retry");
  });

  it("done, then up to date", () => {
    const card = content({ calls: 0, files: 0, lastRun: { built: 6, failed: [], stopped: false, pagesCreated: 4, pagesUpdated: 3 } });
    expect(card.lines).toEqual(["✓ Brain updated: 6 sources → 4 new pages, 3 updated.", "Your brain is up to date."]);
    expect(card.button).toBeUndefined();
  });

  it("waiting: names the items and offers Build all", () => {
    const card = content({ calls: 1, files: 1, waitingNames: ["Call · 16 Dec 14:00", "notes.md"] });
    expect(card.lines).toEqual(["**1 call and 1 file are waiting for your brain.**", "• Call · 16 Dec 14:00", "• notes.md"]);
    expect(card.button).toBe("Build all");
  });

  it("given up: one item on one line, under the up-to-date line", () => {
    const card = content({ calls: 0, files: 0, gaveUp: [{ name: "big.pdf", error: "too long" }], gaveUpCount: 1 });
    expect(card.lines).toEqual(["Your brain is up to date.", "Couldn't build 1 item: big.pdf — too long"]);
    expect(card.button).toBeUndefined();
  });

  it("given up: names three, counts the rest, and keeps the state's own lines and button", () => {
    const gaveUp = ["a.pdf", "b.pdf", "c.pdf", "d.pdf"].map((name) => ({ name, error: "empty file" }));
    const card = content({
      calls: 0,
      files: 1,
      gaveUp,
      gaveUpCount: 5,
      lastRun: { built: 5, failed: [{ name: "plan.md", state: "failed", error: "empty file" }], stopped: false, pagesCreated: 4, pagesUpdated: 3 },
    });
    expect(card.lines).toEqual([
      "**5 sources built, 1 failed**",
      "✗ plan.md: empty file",
      "Couldn't build 5 items:",
      "✗ a.pdf — empty file",
      "✗ b.pdf — empty file",
      "✗ c.pdf — empty file",
      "…and 2 more",
    ]);
    expect(card.button).toBe("Retry");
  });

  it("given up: not shown while building", () => {
    const card = content({ calls: 0, files: 0, continuing: true, gaveUp: [{ name: "big.pdf", error: "too long" }], gaveUpCount: 1 });
    expect(card.lines).toEqual(["**⏳ Building your brain…**"]);
  });
});
