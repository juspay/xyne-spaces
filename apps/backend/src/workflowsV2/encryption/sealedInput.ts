/**
 * A workflow step's text input that the worker must not read: a reply's content, a ticket's
 * description, a canvas's title and body.
 *
 * The workflow definition holds such a field in one of three forms, and the step gets it as the
 * engine resolved it:
 *   - storage ciphertext (`ENC:v1|<dekId>|…`): the author's text, sealed when the workflow was
 *     saved, or a whole-field `{{ref}}` to a sealed value. It is wrapped as an `UnreadableString`
 *     and stored as it is.
 *   - `{ template, values }`: the author's text with `{{refs}}` in it. `template` is the sealed
 *     text, `values` the engine's value for each ref (the builder lists every ref the text holds,
 *     so the engine resolves them without reading the text). The encryption service puts them in
 *     (compose template `workflowText`) and returns the result sealed.
 *   - a plain string: a definition saved before its text was sealed, or with encryption off. It is
 *     used as it is.
 *
 * Nothing here opens a sealed value: the text is only ever read by the encryption service.
 */
import { z } from 'zod/v3';
import { variableRef } from '@xyne/workflow-sdk';
import { UnreadableString, workflowTextTemplate } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/sealedBuilder';
import { sealWorkspaceText } from './workflowTransit';

/** Storage ciphertext under a DEK; transit ciphertext (`tk-…`) is not something a definition holds. */
const STORAGE_CIPHERTEXT = /^ENC:v1\|(?!tk-)[^|]+\|/;

/** `{ template, values }`: the author's sealed text and the run's value for each `{{ref}}` in it. */
export const WorkflowTextSchema = z.object({
  template: z.string().min(1),
  values: z.record(z.string(), z.unknown()),
});
export type WorkflowTextInput = z.infer<typeof WorkflowTextSchema>;

/**
 * A step config field holding sealed text: a string (or a `{{ref}}` to one), or `{ template, values }`.
 * `text` is the plain string's schema (non-empty unless the field allows empty text).
 */
export function sealedTextField(text: z.ZodString = z.string().min(1)) {
  return z.union([variableRef(text), WorkflowTextSchema]);
}

export class SealedInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedInputError';
  }
}

export function isStorageCiphertext(value: unknown): value is string {
  return typeof value === 'string' && STORAGE_CIPHERTEXT.test(value);
}

function isWorkflowText(value: unknown): value is WorkflowTextInput {
  return WorkflowTextSchema.safeParse(value).success;
}

/**
 * One resolved ref's value as `workflowText` takes it: sealed values stay sealed; plain values
 * become text the way the engine puts them into a template (objects as JSON).
 */
function composeValue(value: unknown): UnreadableString | string | null {
  if (value instanceof UnreadableString) return value;
  if (isStorageCiphertext(value)) return UnreadableString.make(value);
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return JSON.stringify(value);
}

/**
 * The text for `input` as the step stores or sends it, always sealed in the worker: an
 * `UnreadableString` when it is sealed or built from sealed text (compose), and plain text (a
 * definition saved before sealing) sealed on the worker's lane (transform-request), so the database
 * layer never sends it to batch-encrypt. `trim` trims plain text before it is sealed. Outside the
 * worker's lane (encryption off) plain text comes back as it is.
 */
export async function sealedText(
  input: unknown,
  options: { workspaceId: string; field: string; trim?: boolean },
): Promise<UnreadableString | string> {
  if (input instanceof UnreadableString) return input;
  if (isStorageCiphertext(input)) return UnreadableString.make(input);
  if (typeof input === 'string') {
    const text = options.trim ? input.trim() : input;
    return text === '' ? text : sealWorkspaceText(text, options.workspaceId);
  }
  if (isWorkflowText(input)) {
    const result = await composeSafe(
      {
        template: workflowTextTemplate,
        inputs: {
          template: UnreadableString.make(input.template),
          values: Object.entries(input.values).map(([name, value]) => ({ name, value: composeValue(value) })),
        },
      },
      { workspaceId: options.workspaceId },
    );
    if (result.unchanged) throw new SealedInputError(`${options.field}: the encryption service built no text`);
    return result.value;
  }
  throw new SealedInputError(`${options.field}: expected text, sealed text or { template, values }`);
}
