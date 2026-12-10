import { test, expect } from "vitest";
import { TWIN_DELIVER_EXTRACT_FIELDS, twinDeliveryFromArgs } from "../src/twin-deliver.js";

const MESSAGE = "⟦ref:r_0123456789abcdef01234567⟧";

test("a leaked call read at the data plane becomes a delivery whose words stay a marker", () => {
  expect(twinDeliveryFromArgs({ action: "react_and_reply", emoji: "👍", message: MESSAGE })).toEqual({
    action: "react_and_reply",
    emoji: "👍",
    message: MESSAGE,
  });
});

test("ids come back in the clear, so a DM still routes", () => {
  expect(twinDeliveryFromArgs({ action: "reply", message: MESSAGE, destination: "dm", dm_user_id: "user_42" })).toMatchObject({
    action: "reply",
    message: MESSAGE,
    destination: { kind: "dm", userId: "user_42" },
  });
});

test("no action it can use (the data plane drops values outside the choices): no delivery", () => {
  expect(twinDeliveryFromArgs({ message: MESSAGE })).toBeNull();
  expect(twinDeliveryFromArgs({ action: "reply" })).toBeNull();
});

test("what claw asks for: closed sets and ids in the clear, the words sealed", () => {
  expect(TWIN_DELIVER_EXTRACT_FIELDS.action.choices).toEqual(["react", "reply", "react_and_reply", "ignore"]);
  expect("maxChars" in TWIN_DELIVER_EXTRACT_FIELDS.message).toBe(true);
  expect("maxChars" in TWIN_DELIVER_EXTRACT_FIELDS.reasoning).toBe(true);
  expect(TWIN_DELIVER_EXTRACT_FIELDS.dm_user_id.pattern).toBe("[A-Za-z0-9_-]{1,64}");
});
