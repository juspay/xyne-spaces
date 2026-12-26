import assert from "node:assert/strict";
import { test } from "node:test";
import { namesTarget } from "./intake.ts";

test("the kind and every row id the page knows must be in what the server named", () => {
  const job = { kind: "schedule-task", slot: "scheduled_jobs/j1/task" };
  assert.equal(namesTarget(job, "schedule-task", { scheduledJobId: "j1" }), true);
  assert.equal(namesTarget(job, "schedule-task", { scheduledJobId: "j2" }), false);
  assert.equal(namesTarget(job, "schedule-label", { scheduledJobId: "j1" }), false);
});

test("a memory file is matched by its agent and name, and a slug's row is the server's to name", () => {
  const file = { kind: "memory-file", slot: "agent_memory_files/ada/u1/notes.md" };
  assert.equal(namesTarget(file, "memory-file", { memoryFile: { agentSlug: "ada", name: "notes.md", shared: false } }), true);
  assert.equal(namesTarget(file, "memory-file", { memoryFile: { agentSlug: "ada", name: "other.md", shared: false } }), false);
  assert.equal(namesTarget({ kind: "agent-prompt", slot: "agents/a1/prompt" }, "agent-prompt", { agentSlug: "ada" }), true);
});
