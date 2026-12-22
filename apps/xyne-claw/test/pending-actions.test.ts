import { expect, test } from "vitest";
import { dedupePendingActions } from "../src/pending-actions.js";

test("two sealed cards for the same tool are both kept, a repeat of one is not", () => {
  const card = (signature: string) => ({ sealedJson: `sealed-${signature}`, tool: "apps-send-message", signature });
  expect(dedupePendingActions([card("a"), card("b"), card("a")])).toEqual([card("a"), card("b")]);
});

test("a card without a signature is compared by its content", () => {
  const card = (title: string) => ({ kind: "publish", title });
  expect(dedupePendingActions([card("x"), card("y"), card("x")])).toEqual([card("x"), card("y")]);
});
