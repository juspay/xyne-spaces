import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createLogger } from "./logger.js";

const log = createLogger("reminders");

/** One of the agent's constant reminders. Its texts may be stored-text markers, which the data plane fills. */
export interface Reminder {
  id: string;
  label: string;
  content: string;
}

/** The reminders an agent's config (`promptInjections`) has switched on. */
export function activeReminders(agentConfig: Record<string, unknown> | undefined): Reminder[] {
  const list = agentConfig?.["promptInjections"];
  return (Array.isArray(list) ? (list as Array<Partial<Reminder> & { enabled?: boolean }>) : [])
    .filter((r) => r.enabled && typeof r.content === "string" && r.content.trim().length > 0)
    .map((r) => ({ id: r.id ?? "", label: r.label || "Reminder", content: r.content! }));
}

/** Adds the reminders as the last message of every model call. */
export function remindersExtension(reminders: Reminder[]): ExtensionFactory {
  return (pi) => {
    pi.on("context", (event) => {
      const body = reminders.map((r) => `### ${r.label}\n${r.content}`).join("\n\n");
      log.info(`Prompt injections: ${reminders.length} applied (turn with ${event.messages.length} prior messages)`);
      return {
        messages: [...event.messages, { role: "user" as const, content: [{ type: "text" as const, text: `[System Reminder]\n${body}` }], timestamp: Date.now() }],
      };
    });
  };
}
