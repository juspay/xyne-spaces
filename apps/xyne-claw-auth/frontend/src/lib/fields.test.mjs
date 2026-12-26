import assert from "node:assert/strict";
import { test } from "node:test";
import { openFields } from "./fields.ts";

const open = async (found) => found.map((v) => (typeof v === "string" ? v.toUpperCase() : v));

test("only the named fields are opened", async () => {
  const row = { systemPrompt: "prompt", description: "text", config: { systemPrompt: "kept" }, tools: ["a"] };
  assert.deepEqual(await openFields(row, ["systemPrompt"], open), { ...row, systemPrompt: "PROMPT" });
});

test("a path goes through lists and keeps each value in its own place", async () => {
  const agent = { systemPrompt: "p", skills: [{ skill: { name: "n1", content: "c1", files: [{ content: "f1" }, { content: "f2" }] } }, { skill: { name: "n2", content: "c2", files: [] } }] };
  assert.deepEqual(await openFields(agent, ["systemPrompt", "skills.skill.content", "skills.skill.files.content"], open), {
    systemPrompt: "P",
    skills: [{ skill: { name: "n1", content: "C1", files: [{ content: "F1" }, { content: "F2" }] } }, { skill: { name: "n2", content: "C2", files: [] } }],
  });
});

test("a list of rows, missing fields and null stay in step", async () => {
  const rows = [{ task: "a", label: null }, { label: "b" }, null];
  assert.deepEqual(await openFields(rows, ["task", "label"], open), [{ task: "A", label: null }, { label: "B" }, null]);
});

test("nothing is asked for when no field is there", async () => {
  const value = { name: "x" };
  assert.equal(await openFields(value, ["content"], () => assert.fail("not asked")), value);
});
