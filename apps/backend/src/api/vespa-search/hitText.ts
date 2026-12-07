import { UnreadableString } from '@xyne/shared';

/**
 * The search's answer with every hit text field the contract marks (searchHitSchema: `title`,
 * `subtitle`, `context`, `searchContext.fileName`, `searchContext.title`) holding a box. Those
 * fields carry a sealed column for some hits and plain text (a channel or user name) for others;
 * the plain ones are boxed too, as one marked field carries every kind of title
 * (invitations.controller's entityTitle does the same), so the framework opens them all alike.
 */
export function boxHitText(body: unknown): unknown {
  if (!isObject(body)) return body;
  const data = body.data;
  if (!isObject(data)) return body;
  return {
    ...body,
    data: {
      ...data,
      ...(Array.isArray(data.results) ? { results: data.results.map(boxHit) } : {}),
      ...(Array.isArray(data.groups)
        ? {
            groups: data.groups.map((group) =>
              isObject(group) && Array.isArray(group.results) ? { ...group, results: group.results.map(boxHit) } : group,
            ),
          }
        : {}),
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof UnreadableString);

/** A plain string as a box; a box, null or anything else as it is. */
const boxed = (value: unknown): unknown => (typeof value === 'string' ? UnreadableString.make(value) : value);

function boxFields(target: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const out = { ...target };
  for (const field of fields) if (field in out) out[field] = boxed(out[field]);
  return out;
}

function boxHit(hit: unknown): unknown {
  if (!isObject(hit)) return hit;
  const out = boxFields(hit, ['title', 'subtitle', 'context']);
  if (isObject(hit.searchContext)) out.searchContext = boxFields(hit.searchContext, ['fileName', 'title']);
  return out;
}
