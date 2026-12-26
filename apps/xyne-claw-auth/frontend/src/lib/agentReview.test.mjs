import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewOf } from "./agentReview.ts";

test("tools are listed by kind and every other setting is in the rest", () => {
  const review = reviewOf({ tools: { subagents: ["triage"], direct: ["spaces__search"], custom: ["c1"], callableAgents: ["ada"], later: 1 }, promptInjections: [{ content: "hi" }] });
  assert.deepEqual([review.subagents, review.direct, review.custom, review.callableAgents], [["triage"], ["spaces__search"], ["c1"], ["ada"]]);
  assert.deepEqual(JSON.parse(review.rest), { promptInjections: [{ content: "hi" }], tools: { later: 1 } });
});

test("a list or tools value of another shape is shown in the rest, and an empty config shows nothing", () => {
  assert.deepEqual(JSON.parse(reviewOf({ tools: { direct: [{ name: "x" }] } }).rest), { tools: { direct: [{ name: "x" }] } });
  assert.deepEqual(JSON.parse(reviewOf({ tools: "all" }).rest), { tools: "all" });
  for (const none of [undefined, null, {}, { tools: { direct: [] } }]) assert.equal(reviewOf(none).rest, undefined);
});
