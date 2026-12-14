import { z } from 'zod';
import { holdsUnreadableSchema, unreadableFieldKinds, type Unreadable } from './unreadable.js';
import type { KindOf, UnreadableKind, UnreadableValue } from './unreadable-kind.js';

/**
 * A value the server stores encrypted but cannot build itself, because it is made from values it
 * holds only encrypted (a forward's XML from the original message's text, a conversation's
 * `*_md` from its message). The backend sends the inputs, encrypted ones as they are stored;
 * the encryption service decrypts them, runs the template's build (@xyne/transform, next to the
 * plaintext) and returns the result encrypted. The backend never reads the text it stores.
 *
 * `inputs` is the shape of what the backend sends: `unreadable.<kind>()` marks the values it holds
 * as `Unreadable` (ciphertext, or plaintext while it is not encrypted); every other field is plain
 * data (ids, timestamps). The build returns a value of the template's output type `V`: a string
 * unless the declaration says otherwise (any other type names its `output` kind, `json`).
 */
export interface ComposeTemplate<S extends z.ZodObject = z.ZodObject, V extends UnreadableValue = UnreadableValue> {
  name: string;
  inputs: S;
  /** The kind of value the build returns. */
  output: KindOf<V>;
  /** The fields `inputs` marks `unreadable.<kind>()`, or that hold one (in an array or object). */
  unreadableFields: readonly string[];
  /** The kind of each field `inputs` marks `unreadable.<kind>()` itself (not one nested inside it). */
  fieldKinds: Readonly<Record<string, UnreadableKind>>;
}

/** A compose template's declaration: its name, inputs and output kind. Its build lives in @xyne/transform. */
export function declareComposeTemplate<S extends z.ZodObject, V extends UnreadableValue = string>(
  template: { name: string; inputs: S } & ([V] extends [string] ? { output?: 'string' } : { output: 'json' }),
): ComposeTemplate<S, V> {
  return {
    ...template,
    output: (template.output ?? 'string') as KindOf<V>,
    unreadableFields: Object.entries(template.inputs.shape)
      .filter(([, field]) => holdsUnreadableSchema(field))
      .map(([name]) => name),
    fieldKinds: unreadableFieldKinds(template.inputs.shape),
  };
}

/** A template's inputs as the backend holds them: its unreadable fields as `Unreadable`. */
export type ComposeInputs<T> = T extends ComposeTemplate<infer S> ? z.output<S> : never;

/** The type of value template `T` builds. */
export type ComposeOutput<T> = T extends ComposeTemplate<z.ZodObject, infer V> ? V : never;

/**
 * What a compose gives back: the new value, encrypted the way the column stores it, or
 * `unchanged` when it equals the `current` value the caller passed (so it skips the write: two
 * encryptions of the same text never compare equal, the plaintexts do).
 */
export type ComposeResult<V extends UnreadableValue = string> = { unchanged: true } | { unchanged: false; value: Unreadable<V> };
