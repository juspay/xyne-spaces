/**
 * A workflow step's text with the run's values put in (compose template `workflowText`): every
 * `{{ name }}` (spaces around the name allowed) becomes that name's value, and empty text when the
 * run has none. `name` is the ref path the workflow builder recorded, such as
 * `trigger.ticket.title`; the text in between is kept as the author wrote it. When a name is
 * listed twice, the first value wins.
 */
const PLACEHOLDER = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

export function fillWorkflowText(template: string, values: readonly { name: string; value: string | null }[]): string {
  const byName = new Map<string, string | null>();
  for (const { name, value } of values) if (!byName.has(name)) byName.set(name, value);
  return template.replace(PLACEHOLDER, (_match, name: string) => byName.get(name) ?? '');
}
