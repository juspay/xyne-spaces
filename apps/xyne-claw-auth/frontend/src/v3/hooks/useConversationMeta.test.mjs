import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetCustomTitles } from "./useConversationMeta.ts";

test("only the account that logs out loses its custom titles; its pins stay", () => {
  const kept = new Map();
  globalThis.window = { localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) } };
  const mine = { a: { title: "A", pinned: true }, b: { title: "B" } };
  kept.set("xyne.chat.convMeta.u1", JSON.stringify(mine));
  kept.set("xyne.chat.convMeta.u2", JSON.stringify(mine));
  forgetCustomTitles("u1");
  assert.deepEqual(JSON.parse(kept.get("xyne.chat.convMeta.u1")), { a: { pinned: true } });
  assert.deepEqual(JSON.parse(kept.get("xyne.chat.convMeta.u2")), mine);
});
