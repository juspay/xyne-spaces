import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalKey, jobDelegation, jobText, jobToApprove } from "./jobApproval.ts";

const shown = { id: "job-1", task: "old prompt", context: "for finance", label: "Digest" };

test("saving a prompt approves the typed prompt with what the card showed", () => {
  const saved = { ...shown, task: "another prompt" };
  assert.deepEqual(jobToApprove(shown, "typed prompt", saved), { ...shown, task: "typed prompt" });
});

test("a saved job with another context or label is shown before it is approved", () => {
  assert.equal(jobToApprove(shown, "typed prompt", { ...shown, context: "for sales" }), null);
  assert.equal(jobToApprove(shown, "typed prompt", { ...shown, label: null }), null);
});

test("an approval names the trimmed texts, and no empty context", () => {
  assert.deepEqual(jobText(" a ", " b "), { task: "a", context: "b" });
  assert.deepEqual(jobText("a", "  "), { task: "a" });
  assert.deepEqual(jobText("a", null), { task: "a" });
});

test("the approval sent for a saved prompt holds the typed prompt, whatever the saved job came back with", () => {
  const card = { ...shown, workspaceId: "ws-1" };
  const target = jobToApprove(card, "typed prompt", { ...card, task: "another prompt" });
  assert.deepEqual(jobDelegation("agent-1", target), { agentId: "agent-1", jobId: "job-1", task: "typed prompt", context: "for finance", workspaceId: "ws-1", label: "Digest" });
});

test("an approval known for a job's texts doesn't count once one of them changes", () => {
  assert.equal(approvalKey(shown), approvalKey({ ...shown, label: "Renamed", status: "paused" }));
  assert.notEqual(approvalKey(shown), approvalKey({ ...shown, task: "new prompt" }));
  assert.notEqual(approvalKey(shown), approvalKey({ ...shown, context: null }));
});
