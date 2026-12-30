import assert from "node:assert/strict";
import { test } from "node:test";
import { agentInLink } from "./agentInLink.ts";

const named = (search) => agentInLink(new URLSearchParams(search));

test("a link names an agent by its handle", () => {
  assert.equal(named("?agent=on-call_2"), "on-call_2");
});

test("anything else in the link names no agent", () => {
  for (const search of ["", "?agent=", "?agent=..", "?agent=a%2Fb", "?agent=a%3Fb", "?agent=a%0A"]) assert.equal(named(search), null, search);
});
