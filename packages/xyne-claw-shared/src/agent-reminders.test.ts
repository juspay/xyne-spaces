import { describe, expect, it } from "vitest";
import { reminderBoxes, remindersChanged, withReminders } from "./agent-reminders.js";

const on = { id: "a", label: "Tone", content: "Be brief.", enabled: true };
const off = { id: "b", label: "Later", content: "Ask first.", enabled: false };

describe("an agent's reminders", () => {
  it("show a box for each in use, and an empty one when there are none", () => {
    expect(reminderBoxes({ promptInjections: [on, off] })).toEqual([on]);
    expect(reminderBoxes({})).toEqual([{ id: "reminder", label: "", content: "", enabled: true }]);
    expect(reminderBoxes({ promptInjections: [{ ...off, id: "reminder" }] })[0]!.id).toBe("reminder-new");
  });

  it("are saved as the list the runtime reads, and one switched off stays", () => {
    const typed = [{ ...reminderBoxes({})[0]!, content: " Answer in Hindi. " }];
    expect(withReminders({ planMode: true }, typed)).toEqual({ planMode: true, promptInjections: [{ id: "reminder", label: "", content: "Answer in Hindi.", enabled: true }] });
    expect(withReminders({ promptInjections: [on, off] }, [{ ...on, content: "" }])).toEqual({ promptInjections: [off] });
    expect(withReminders({ promptInjections: [on] }, [{ ...on, content: " " }])).toEqual({});
  });

  it("changed when a label, an id or the order did", () => {
    const other = { id: "c", label: "", content: "Ask first.", enabled: true };
    for (const boxes of [[{ ...on, label: "Style" }, other], [{ ...on, id: "z" }, other], [other, on]]) expect(remindersChanged({ promptInjections: [on, other] }, boxes)).toBe(true);
  });

  it("not changed by spaces around a text or an empty box", () => {
    expect(remindersChanged({ promptInjections: [on] }, [{ ...on, content: "Be brief. " }])).toBe(false);
    expect(remindersChanged({}, reminderBoxes({}))).toBe(false);
    expect(remindersChanged({ promptInjections: [on] }, [{ ...on, content: "Be kind." }])).toBe(true);
  });
});
