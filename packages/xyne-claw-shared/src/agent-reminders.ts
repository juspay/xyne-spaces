/**
 * An agent's constant reminders: the list `config.promptInjections`, which the runtime adds to
 * every model call. The editors that show boxes of text and no labels or switches read and write
 * the list with these; a reminder switched off elsewhere stays as it is.
 */
export interface AgentReminder {
  id: string;
  label: string;
  content: string;
  enabled: boolean;
}

const all = (config: Record<string, unknown> | null | undefined): AgentReminder[] => {
  const list = config?.["promptInjections"];
  return (Array.isArray(list) ? (list as Array<Partial<AgentReminder> | null>) : []).map((r, i) => ({
    id: r?.id || `reminder-${i + 1}`,
    label: r?.label ?? "",
    content: r?.content ?? "",
    enabled: r?.enabled === true,
  }));
};

/** The reminders in use, a box each; one empty box when there are none. */
export function reminderBoxes(config: Record<string, unknown> | null | undefined): AgentReminder[] {
  const list = all(config);
  const used = list.filter((r) => r.enabled);
  if (used.length > 0) return used;
  let id = "reminder";
  while (list.some((r) => r.id === id)) id += "-new";
  return [{ id, label: "", content: "", enabled: true }];
}

/** `config` with its reminders in use replaced by `boxes`; an empty box is no reminder. */
export function withReminders(config: Record<string, unknown> | null | undefined, boxes: AgentReminder[]): Record<string, unknown> {
  const { promptInjections: _, ...rest } = config ?? {};
  const next = [...boxes.map((r) => ({ ...r, content: r.content.trim() })).filter((r) => r.content), ...all(config).filter((r) => !r.enabled)];
  return next.length > 0 ? { ...rest, promptInjections: next } : rest;
}

const saved = (boxes: AgentReminder[]) => boxes.map((r) => [r.id, r.label, r.content.trim()]).filter(([, , content]) => content);

/** Whether saving the boxes changes a reminder in use: its text, its label, its id or its place. */
export const remindersChanged = (config: Record<string, unknown> | null | undefined, boxes: AgentReminder[]): boolean =>
  JSON.stringify(saved(reminderBoxes(config))) !== JSON.stringify(saved(boxes));
