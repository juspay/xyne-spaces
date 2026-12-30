import { describe, expect, it } from "vitest";
import { ExtensionRunner } from "@earendil-works/pi-coding-agent";
import { activeReminders, remindersExtension } from "../src/reminders.js";

const marker = `⟦text:t_${"a".repeat(24)}⟧`;

/** What pi sends the model for `messages` in a run with this agent config. */
async function modelMessages(agentConfig: Record<string, unknown>, messages: unknown[]): Promise<unknown[]> {
  const handlers = new Map<string, unknown[]>();
  remindersExtension(activeReminders(agentConfig))({ on: (event: string, h: unknown) => handlers.set(event, [h]) } as never);
  const runner = Object.assign(Object.create(ExtensionRunner.prototype) as InstanceType<typeof ExtensionRunner>, {
    extensions: [{ path: "reminders", handlers }],
    createContext: () => ({}),
    emitError: (e: { error: string }) => {
      throw new Error(e.error);
    },
  });
  return runner.emitContext(messages as never);
}

describe("an agent's constant reminders", () => {
  it("end every model call, those switched on, with their texts as the config holds them", async () => {
    const promptInjections = [
      { id: "a", label: marker, content: marker, enabled: true },
      { id: "b", label: "", content: "Be brief.", enabled: true },
      { id: "c", label: "Off", content: "Not this.", enabled: false },
      { id: "d", label: "Empty", content: " ", enabled: true },
    ];
    const turn = [{ role: "user", content: [{ type: "text", text: "Hi" }] }];
    const sent = await modelMessages({ promptInjections }, turn);
    expect(sent).toEqual([...turn, { role: "user", content: [{ type: "text", text: `[System Reminder]\n### ${marker}\n${marker}\n\n### Reminder\nBe brief.` }], timestamp: expect.any(Number) }]);
  });

  it("are none for a config without any", () => {
    for (const config of [undefined, {}, { promptInjections: "x" }]) expect(activeReminders(config)).toEqual([]);
  });
});
