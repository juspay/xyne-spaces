/** Which of claw-auth's run starts say the run's own person sent the message that starts it: a list, so a new one is looked at. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");
const STARTS = new Set(["runFor", "openRunStream", "startRun", "dispatchOrQueueChannelRun", "dispatchSlackRun", "beginChatRun", "claimOrQueue", "enqueueMessage", "agentRunRepository.start"]);

/** Every start in the sources: `file function` → whether each names `startedByPerson`. */
function starts(): Map<string, boolean[]> {
  const found = new Map<string, boolean[]>();
  for (const file of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const source = ts.createSourceFile(file, readFileSync(join(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node, inside: string): void => {
      if (ts.isFunctionDeclaration(node) && node.name) inside = node.name.text;
      if (ts.isCallExpression(node) && STARTS.has(node.expression.getText().replace(/\s+/g, ""))) {
        const key = `${file} ${inside}`.trim();
        found.set(key, [...(found.get(key) ?? []), /\bstartedByPerson\b/.test(node.getText())]);
      }
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(source, "");
  }
  return found;
}

describe("the run starts that say the person started the run", () => {
  const all = starts();

  it("are the ones a person's message comes in by, and the queue that keeps it", () => {
    const marked = [...all].filter(([, calls]) => calls.includes(true)).map(([where]) => where).sort();
    expect(marked).toEqual([
      "lib/chat-run-record.ts beginChatRun",
      "queue/provider-retry-worker.ts rerun",
      "routes/approval-retry.ts",
      "routes/webhook.ts handleWebhook",
      "routes/webhook.ts redispatchQueuedMessage",
      "routes/webhook.ts redispatchStoredQueuedMessage",
      "surfaces/messaging/busy.ts dispatchOrQueueChannelRun",
      "surfaces/messaging/dispatch.ts postChannelRun",
      "surfaces/messaging/inbound.ts handleOne",
      "surfaces/messaging/threads/orchestrator.ts dispatchTask",
      "surfaces/slack/dispatch.ts dispatchSlackRun",
    ]);
  });

  it.each([
    ["a workflow trigger", "routes/chain-workflows.ts"],
    ["a chain handoff, a plan's second turn and a goal's next turn", "routes/webhook.ts handleRunResult"],
    ["a nudge", "proactive/deliver.ts deliverNudge"],
    ["an experiment's epoch", "lib/experiment.ts dispatchExperimentRun"],
    ["an evaluation's arm", "lib/eval-run.ts"],
    ["a chat going on after a sign-in", "surfaces/messaging/busy.ts continueInChat"],
    ["a card's continuation", "lib/xyne-ai-continuation.ts dispatchAsUser"],
    ["an approval's continuation", "lib/local-harness-approval.ts"],
    ["a card's click", "routes/flow-action.ts"],
  ])("leave out %s", (_what, where) => {
    const calls = [...all].filter(([key]) => key.startsWith(where)).flatMap(([, marks]) => marks);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls).not.toContain(true);
  });
});
