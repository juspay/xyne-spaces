import assert from "node:assert/strict";
import { test } from "node:test";
import { agentInLink } from "./agentInLink.ts";

const named = (search) => agentInLink(new URLSearchParams(search));

test("a link names an agent by its handle", () => {
  for (const handle of ["on-call_2", "data.bot", "日本語", "my agent", "a/b"]) assert.equal(named(`?agent=${encodeURIComponent(handle)}`), handle);
});

test("an empty or a dot handle names no agent", () => {
  for (const search of ["", "?agent=", "?agent=%20", "?agent=.", "?agent=.."]) assert.equal(named(search), null, search);
});
