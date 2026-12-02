// Compile-time checks of the unreadable kinds: every `@ts-expect-error` line must be an error,
// and the lines without one must compile. Checked by `tsc -p test/types` in the test script.
import { z } from 'zod';
import { defineRequestContract } from '../../src/enc-contracts/define.js';
import { defineRoute } from '../../src/enc-contracts/api-route.js';
import { derive } from '../../src/enc-contracts/extractors.js';
import { encodePlaintext } from '../../src/enc-contracts/unreadable-kind.js';
import { hasText, unreadable, Unreadable, type KindOfUnreadable } from '../../src/enc-contracts/unreadable.js';
import type { ColumnKind } from '../../src/zero/column-kind.js';

const sections = z.array(z.object({ title: z.string() }));

// A string field may derive string facts.
defineRequestContract({
  schema: z.object({ content: unreadable.string() }),
  sourceToDerived: { content: { userIds: derive.userIds } },
});

// A JSON field may be encrypted with nothing derived from it.
defineRequestContract({
  schema: z.object({ sections: unreadable.json(sections) }),
  sourceToDerived: { sections: {} },
});

defineRequestContract({
  schema: z.object({ sections: unreadable.json(sections) }),
  // @ts-expect-error a string extractor on a JSON field
  sourceToDerived: { sections: { userIds: derive.userIds } },
});

defineRoute({
  method: 'POST',
  path: '/x',
  body: z.object({ sections: unreadable.json(sections) }),
  // @ts-expect-error a string extractor on a JSON body field
  sourceToDerived: { sections: { textIsEmpty: derive.textIsEmpty } },
  response: z.object({}),
});

// Each marker carries its kind into the handler's type.
type Out = z.output<z.ZodObject<{ a: ReturnType<typeof unreadable.string>; b: ReturnType<typeof unreadable.json<typeof sections>> }>>;
const kindA: KindOfUnreadable<Out['a']> = 'string';
const kindB: KindOfUnreadable<Out['b']> = 'json';
// @ts-expect-error a JSON field is not a string field
const kindBWrong: KindOfUnreadable<Out['b']> = 'string';

// A JSON field's callers send the plain value, typed by its schema.
const jsonInput: z.input<ReturnType<typeof unreadable.json<typeof sections>>> = [{ title: 't' }];
// @ts-expect-error not the schema's shape
const jsonInputWrong: z.input<ReturnType<typeof unreadable.json<typeof sections>>> = [{ name: 't' }];

// An Unreadable of one kind is not one of another; any kind is an Unreadable.
declare const json: Unreadable<'json'>;
declare const text: Unreadable<'string'>;
const anyKind: Unreadable = json;
// @ts-expect-error JSON where text is expected
const notText: Unreadable<'string'> = json;
hasText(text);
// @ts-expect-error hasText reads text only
hasText(json);

// Plaintext encoding is typed by kind.
encodePlaintext('json', { a: [1, 2] });
// @ts-expect-error a string kind takes a string
encodePlaintext('string', { a: 1 });

// Column kinds come from the Zero schema.
const titleKind: ColumnKind<'canvases', 'title'> = 'string';
// @ts-expect-error canvases.title is a string column
const titleKindWrong: ColumnKind<'canvases', 'title'> = 'json';

export { kindA, kindB, kindBWrong, jsonInput, jsonInputWrong, anyKind, notText, titleKind, titleKindWrong };
