import assert from "node:assert/strict";
import { test } from "node:test";
import { jobToApprove } from "./jobApproval.ts";

const shown = { id: "job-1", workspaceId: "ws-1", task: "Send the digest", context: "For finance", label: "Digest" };

test("saving a prompt approves the job on the card with the typed prompt", () => {
  const saved = { ...shown, id: "job-2", workspaceId: "ws-2", task: "Another task" };
  assert.deepEqual(jobToApprove(shown, "Send the weekly digest", saved), { ...shown, task: "Send the weekly digest" });
});

test("nothing is approved when the saved job has another context or label than the card", () => {
  for (const change of [{ context: "For sales" }, { context: null }, { label: "Other" }]) {
    assert.equal(jobToApprove(shown, "Send the weekly digest", { ...shown, ...change }), null);
  }
});
