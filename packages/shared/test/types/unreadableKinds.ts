// Compile-time checks of the unreadable kinds: every `@ts-expect-error` line must be an error,
// and the lines without one must compile. Checked by `tsc -p test/types` in the test script.
import { z } from 'zod';
import {
  defineRequestContract,
  defineRoute,
  derive,
  encodePlaintext,
  hasText,
  openForEncryptionService,
  openForZeroWrite,
  unreadable,
  Unreadable,
  type AnyUnreadable,
  type KindOfUnreadable,
  type ValueOfUnreadable,
} from '@xyne/spec';
import type { ColumnKind, ColumnValue } from '../../src/zero/column-kind.js';

const sections = z.array(z.object({ title: z.string() }));

// A string field may derive string facts.
defineRequestContract({
  schema: z.object({ content: unreadable.text() }),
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
type Out = z.output<z.ZodObject<{ a: ReturnType<typeof unreadable.text>; b: ReturnType<typeof unreadable.json<typeof sections>> }>>;
const kindA: KindOfUnreadable<Out['a']> = 'string';
const kindB: KindOfUnreadable<Out['b']> = 'json';
// @ts-expect-error a JSON field is not a string field
const kindBWrong: KindOfUnreadable<Out['b']> = 'string';

// A JSON field's callers send the plain value, typed by its schema.
const jsonInput: z.input<ReturnType<typeof unreadable.json<typeof sections>>> = [{ title: 't' }];
// @ts-expect-error not the schema's shape
const jsonInputWrong: z.input<ReturnType<typeof unreadable.json<typeof sections>>> = [{ name: 't' }];

// A JSON field carries its schema's exact type to the handler.
const sectionsValue: ValueOfUnreadable<Out['b']> = [{ title: 't' }];
// @ts-expect-error not the schema's shape
const sectionsValueWrong: ValueOfUnreadable<Out['b']> = [{ name: 't' }];

// @ts-expect-error a JSON field cannot hold a bare string: that is unreadable.text()
unreadable.json(z.string());

// An Unreadable says what it holds: a bare `Unreadable` is a compile error.
// @ts-expect-error Unreadable needs its value type
type Bare = Unreadable;

// An Unreadable holds exactly its type: not another, not a wider or narrower shape.
type Amount = { amount: number; note: string };
declare const json: Unreadable<Amount>;
declare const text: Unreadable<string>;
const sameShape: Unreadable<{ amount: number; note: string }> = json;
// @ts-expect-error JSON where text is expected
const notText: Unreadable<string> = json;
// @ts-expect-error a field fewer than the value holds
const narrower: Unreadable<{ amount: number }> = json;
// @ts-expect-error a field more than the value holds
const wider: Unreadable<Amount & { currency: string }> = json;
const opened: string | Amount = openForZeroWrite(json);

// Any of them is an AnyUnreadable: a door gives what it holds as unknown, or as text for the
// encryption service.
const anyOne: AnyUnreadable = json;
// @ts-expect-error the value's type is not known from an AnyUnreadable
const openedAny: string | Amount = openForZeroWrite(anyOne);
const forService: string = openForEncryptionService(anyOne);

hasText(text);
// @ts-expect-error hasText reads text only
hasText(json);

// Unreadable.text gives text as `string`, whatever literal it is made from.
const made: Unreadable<string> = Unreadable.text('');
// Unreadable.json takes its type at the call, and a value of that type.
const madeJson: Unreadable<Amount> = Unreadable.json<Amount>({ amount: 1, note: 'n' });
// @ts-expect-error Unreadable.json needs its type written at the call
Unreadable.json({ amount: 1, note: 'n' });
// @ts-expect-error not the declared type's shape
Unreadable.json<Amount>({ amount: 1 });
// @ts-expect-error text is Unreadable.text
Unreadable.json<string>('x');

// Plaintext encoding is typed by kind.
encodePlaintext('json', { a: [1, 2] });
// @ts-expect-error a string kind takes a string
encodePlaintext('string', { a: 1 });

// Column kinds come from the Zero schema.
const titleKind: ColumnKind<'canvases', 'title'> = 'string';
// @ts-expect-error canvases.title is a string column
const titleKindWrong: ColumnKind<'canvases', 'title'> = 'json';
const titleValue: ColumnValue<'canvases', 'title'> = 't';
// @ts-expect-error a json() column without a shape has no kind: it cannot be listed unreadable
const shapelessJson: ColumnKind<'summary_templates', 'sections'> = 'json';

export {
  kindA,
  kindB,
  kindBWrong,
  jsonInput,
  jsonInputWrong,
  sectionsValue,
  sectionsValueWrong,
  sameShape,
  notText,
  narrower,
  wider,
  opened,
  openedAny,
  forService,
  made,
  madeJson,
  titleKind,
  titleKindWrong,
  titleValue,
  shapelessJson,
};
export type { Bare };
