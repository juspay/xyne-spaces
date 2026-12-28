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
 *   - a plain string: the author's text as the definition holds it. It is sealed here. When the
 *     engine put a run's sealed values into it, they are marked (embeddedSealed.ts) and the
 *     encryption service joins the text into one sealed value.
 *
 * Nothing here opens a sealed value: the text is only ever read by the encryption service.
 */
import { z } from 'zod/v3';
import { variableRef } from '@xyne/workflow-sdk';
import { UnreadableString, workflowTextTemplate } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { holdsEmbeddedSealed, holdsSealed, joinSealed, textOf } from './embeddedSealed';
import { isStorageCiphertext, sealWorkspaceText } from './workflowTransit';

/** `{ template, values }`: the author's sealed text and the run's value for each `{{ref}}` in it. */
export const WorkflowTextSchema = z.object({
  template: z.string().min(1),
  values: z.record(z.string(), z.unknown()),
});
type WorkflowTextInput = z.infer<typeof WorkflowTextSchema>;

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
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value);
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
  options: { workspaceId: string; field: string; trim?: boolean }
): Promise<UnreadableString | string> {
  if (input instanceof UnreadableString) return input;
  if (isStorageCiphertext(input)) return UnreadableString.make(input);
  // The author's plain text with a run's sealed values in it (embeddedSealed.ts): one sealed text.
  if (holdsEmbeddedSealed(input))
    return UnreadableString.make(await joinSealed(input, options.workspaceId));
  if (typeof input === 'string') {
    const text = options.trim ? input.trim() : input;
    return text === '' ? text : sealWorkspaceText(text, options.workspaceId);
  }
  if (isWorkflowText(input)) {
    // A list or an object with sealed text in it goes into the text as the engine writes it (JSON),
    // with its sealed values opened where the text is built, never as their ciphertext.
    const values = await Promise.all(
      Object.entries(input.values).map(async ([name, value]) => ({
        name,
        value:
          value !== null &&
          typeof value === 'object' &&
          !(value instanceof UnreadableString) &&
          holdsSealed(value)
            ? UnreadableString.make(await joinSealed(textOf(value), options.workspaceId))
            : composeValue(value),
      }))
    );
    const result = await composeSafe(
      {
        template: workflowTextTemplate,
        inputs: {
          template: UnreadableString.make(input.template),
          values,
        },
      },
      { workspaceId: options.workspaceId }
    );
    if (result.unchanged)
      throw new SealedInputError(`${options.field}: the encryption service built no text`);
    return result.value;
  }
  throw new SealedInputError(
    `${options.field}: expected text, sealed text or { template, values }`
  );
}

/** Whether a config field takes sealed text: one declared with `sealedTextField`, optional or not. */
function takesSealedText(field: z.ZodTypeAny): boolean {
  let schema = field;
  while (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault
  ) {
    schema = schema._def.innerType as z.ZodTypeAny;
  }
  return (
    schema instanceof z.ZodUnion &&
    (schema._def.options as z.ZodTypeAny[]).includes(WorkflowTextSchema)
  );
}

/**
 * Fails a step whose plain field got sealed text. A field declared with `sealedTextField` takes
 * it; every other field (an id, a fixed value, text the step reads itself) is used as it is, so
 * ciphertext there would be stored or sent as if it were the value. The run's values are sealed
 * (storedRunJson.ts), and the author may wire any of them to any field: this is where that is
 * caught, as the backend's types catch an UnreadableString given to a plain field.
 */
export function assertPlainInput(step: string, schema: z.ZodTypeAny, config: unknown): void {
  if (!(schema instanceof z.ZodObject) || !config || typeof config !== 'object') return;
  const shape = schema.shape as Record<string, z.ZodTypeAny>;
  for (const [field, value] of Object.entries(config)) {
    if (shape[field] && takesSealedText(shape[field])) continue;
    if (holdsSealed(value)) {
      throw new SealedInputError(
        `${step}: "${field}" received encrypted content, and it takes plain values only. Branch on the value with a condition and set "${field}" in each branch.`
      );
    }
  }
}

type PlainInputStep = { type?: unknown; configSchema?: unknown; execute?: unknown };

/**
 * Each of `steps` checks its config with `assertPlainInput` before it runs. Its `execute` is wrapped
 * once at start-up, as the steps' outputs are (storedRunJson.ts sealStepOutputs). Only for steps that
 * declare their sealed fields with `sealedTextField` (this backend's own): the SDK's built-in steps
 * take sealed values in their plain fields and hand them to the encryption service themselves.
 */
export function preparePlainInputs(steps: ReadonlyArray<object>): void {
  for (const step of steps as ReadonlyArray<PlainInputStep>) {
    const original = step.execute;
    if (typeof original !== 'function' || !(step.configSchema instanceof z.ZodType)) continue;
    const schema = step.configSchema;
    step.execute = function (this: unknown, ...args: unknown[]): unknown {
      assertPlainInput(String(step.type), schema, args[0]);
      return original.apply(this, args);
    };
  }
}
