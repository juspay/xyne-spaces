import { z } from 'zod';
import { UnreadableString, holdsUnreadableSchema } from './unreadable-string.js';

/**
 * A value the server stores encrypted but cannot build itself, because it is made from values it
 * holds only encrypted (a forward's XML from the original message's text, a conversation's
 * `*_md` from its message). The backend sends the inputs, encrypted ones as they are stored;
 * the encryption service decrypts them, runs the template's build (@xyne/transform, next to the
 * plaintext) and returns the result encrypted. The backend never reads the text it stores.
 *
 * `inputs` is the shape of what the backend sends: `unreadableString()` marks the values it holds
 * as `UnreadableString` (ciphertext, or plaintext while it is not encrypted); every other field
 * is plain data (ids, timestamps).
 */
export interface ComposeTemplate<S extends z.ZodObject = z.ZodObject> {
  name: string;
  inputs: S;
  /** The fields `inputs` marks `unreadableString()`, or that hold one (in an array or object). */
  unreadableFields: readonly string[];
}

/** A compose template's declaration: its name and inputs. Its build lives in @xyne/transform. */
export function declareComposeTemplate<S extends z.ZodObject>(template: { name: string; inputs: S }): ComposeTemplate<S> {
  return {
    ...template,
    unreadableFields: Object.entries(template.inputs.shape)
      .filter(([, field]) => holdsUnreadableSchema(field))
      .map(([name]) => name),
  };
}

/** A template's inputs as the backend holds them: its unreadable fields as `UnreadableString`. */
export type ComposeInputs<T> = T extends ComposeTemplate<infer S> ? z.output<S> : never;

/**
 * What a compose gives back: the new value, encrypted the way the column stores it, or
 * `unchanged` when it equals the `current` value the caller passed (so it skips the write: two
 * encryptions of the same text never compare equal, the plaintexts do).
 */
export type ComposeResult =
  | { unchanged: true }
  | {
      unchanged: false;
      value: UnreadableString;
      /**
       * Only `workflowExpression`: the result itself when it is a number, true/false or nothing
       * (`null`, or empty text); `value` is its text, sealed.
       */
      plain?: number | boolean | null | '';
      /** Only `workflowExpression`: a list or an object result in its shape, each text in it stored ciphertext. */
      json?: unknown;
    };
