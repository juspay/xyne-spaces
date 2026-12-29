/**
 * A workflow step's text with the run's values put in (compose template `workflowText`): every
 * `{{ name }}` (spaces around the name allowed) becomes that name's value, and empty text when the
 * run has none. `name` is the ref path the workflow builder recorded, such as
 * `trigger.ticket.title`; the text in between is kept as the author wrote it. When a name is
 * listed twice, the first value wins.
 */
export function fillWorkflowText(template: string, values: readonly { name: string; value: string | null }[]): string {
  const byName = new Map<string, string | null>();
  for (const { name, value } of values) if (!byName.has(name)) byName.set(name, value);
  // One pass, no regular expression: the author's text can be long, and this runs on every fill.
  // A placeholder is `{{`, then text with no `{` or `}` that is not only spaces, then `}}`.
  let out = '';
  let copied = 0;
  let at = template.indexOf('{{');
  while (at !== -1) {
    let end = at + 2;
    while (end < template.length && template[end] !== '{' && template[end] !== '}') end++;
    const name = template.slice(at + 2, end).trim();
    if (template.startsWith('}}', end) && name !== '') {
      out += template.slice(copied, at) + (byName.get(name) ?? '');
      copied = end + 2;
      at = template.indexOf('{{', copied);
    } else {
      at = template.indexOf('{{', at + 1);
    }
  }
  return out + template.slice(copied);
}
