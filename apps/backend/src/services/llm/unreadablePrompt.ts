/**
 * Prompt parts built from sealed values, for chatCompletion and the other AI exits. The text
 * is shaped by compose templates next to the plaintext (area1 templates in @xyne/shared), so
 * the backend never reads it; what comes back is one box, sent as one whole message part.
 */
import { unreadableJsonTemplate, joinTextTemplate } from '@xyne/spec';
import { UnreadableString } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import type { UnreadablePart, UnreadableText } from '@/services/encryption/egress';

type TextStep = 'trim' | 'stripHtml';
type ShapeStep = TextStep | 'stripCitations' | 'markdownToHtml';

/** A sealed value placed in a sealedJson input after these steps (HTML to text, trim, cut). */
export class ShapedUnreadable {
  constructor(
    readonly value: UnreadableString | null,
    readonly steps?: readonly TextStep[],
    readonly maxLength?: number,
  ) {}
}

/** `value` with `steps` applied (in order) and cut to `maxLength`, inside a sealedJson input. */
export const shaped = (
  value: UnreadableString | null,
  options: { steps?: readonly TextStep[]; maxLength?: number } = {},
): ShapedUnreadable => new ShapedUnreadable(value, options.steps, options.maxLength);

/**
 * A text value made of plain parts and sealed values (each optionally shaped), joined and cut
 * to `maxLength` inside a sealedJson input: a message's text with its attachment names.
 */
export class JoinedUnreadable {
  constructor(
    readonly parts: readonly (string | UnreadableString | ShapedUnreadable)[],
    readonly maxLength?: number,
  ) {}
}

export const joined = (
  parts: readonly (string | UnreadableString | ShapedUnreadable)[],
  options: { maxLength?: number } = {},
): JoinedUnreadable => new JoinedUnreadable(parts, options.maxLength);

type JoinPart = string | { sealed: UnreadableString | null; steps?: TextStep[]; maxLength?: number };

type Leaf = {
  path: (string | number)[];
  value?: UnreadableString | null;
  parts?: JoinPart[];
  steps?: TextStep[];
  maxLength?: number;
};

const joinPart = (part: string | UnreadableString | ShapedUnreadable): JoinPart =>
  typeof part === 'string'
    ? part
    : part instanceof UnreadableString
      ? { sealed: part }
      : {
          sealed: part.value,
          ...(part.steps ? { steps: [...part.steps] } : {}),
          ...(part.maxLength !== undefined ? { maxLength: part.maxLength } : {}),
        };

/** `value` with each box (or ShapedUnreadable) replaced by null, and where they were. */
function split(value: unknown, path: (string | number)[], leaves: Leaf[]): unknown {
  if (value instanceof UnreadableString) {
    leaves.push({ path, value });
    return null;
  }
  if (value instanceof JoinedUnreadable) {
    if (!value.parts.some((part) => typeof part !== 'string')) {
      const text = (value.parts as string[]).join('');
      return value.maxLength !== undefined ? text.slice(0, value.maxLength) : text;
    }
    leaves.push({
      path,
      parts: value.parts.map(joinPart),
      ...(value.maxLength !== undefined ? { maxLength: value.maxLength } : {}),
    });
    return null;
  }
  if (value instanceof ShapedUnreadable) {
    leaves.push({
      path,
      value: value.value,
      ...(value.steps ? { steps: [...value.steps] } : {}),
      ...(value.maxLength !== undefined ? { maxLength: value.maxLength } : {}),
    });
    return null;
  }
  if (Array.isArray(value)) return value.map((item, index) => split(item, [...path, index], leaves));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, split(item, [...path, key], leaves)]),
    );
  }
  return value;
}

/**
 * JSON.stringify(value, null, indent) for a value holding sealed values (boxes, or `shaped`
 * ones): plain text when it holds none, else one box built by the sealedJson template.
 */
export async function unreadableJson(
  value: unknown,
  options: { workspaceId: string; indent?: number },
): Promise<string | UnreadableString> {
  const leaves: Leaf[] = [];
  const skeleton = split(value, [], leaves);
  if (leaves.length === 0) return JSON.stringify(value, null, options.indent);
  const result = await composeSafe(
    {
      template: unreadableJsonTemplate,
      inputs: { skeleton, sealed: leaves, ...(options.indent !== undefined ? { indent: options.indent } : {}) },
    },
    { workspaceId: options.workspaceId },
  );
  if (result.unchanged) throw new Error('sealedJson: compose returned unchanged without a current value');
  return result.value;
}

/** Whether a UnreadableText holds a box. */
export const holdsUnreadable = (text: UnreadableText | UnreadablePart): boolean =>
  Array.isArray(text) ? text.some((part) => part instanceof UnreadableString) : text instanceof UnreadableString;

/**
 * A UnreadableText as one value: the joined text when it is all plain, else one box (joinText
 * template). For exits that take a single string field (a claw run's task or instructions).
 */
export async function unreadableTextValue(
  text: UnreadableText | UnreadablePart,
  options: { workspaceId: string },
): Promise<string | UnreadableString> {
  const parts: UnreadableText = Array.isArray(text) ? (text as UnreadableText) : [text as UnreadablePart];
  if (!holdsUnreadable(parts)) return parts.join('');
  if (parts.length === 1) return parts[0];
  const result = await composeSafe(
    {
      template: joinTextTemplate,
      inputs: { parts: parts.map((part) => (part instanceof UnreadableString ? { sealed: part } : part)) },
    },
    { workspaceId: options.workspaceId },
  );
  if (result.unchanged) throw new Error('sealedTextValue: compose returned unchanged without a current value');
  return result.value;
}

/** One sealed value with steps applied (HTML to text, trim, cut), as a box: a prompt part. */
export async function shapedText(
  value: UnreadableString,
  options: { workspaceId: string; steps?: ShapeStep[]; maxLength?: number; fallback?: string },
): Promise<UnreadableString> {
  const result = await composeSafe(
    {
      template: joinTextTemplate,
      inputs: {
        parts: [
          {
            sealed: value,
            ...(options.steps ? { steps: options.steps } : {}),
            ...(options.maxLength !== undefined ? { maxLength: options.maxLength } : {}),
            ...(options.fallback !== undefined ? { fallback: options.fallback } : {}),
          },
        ],
      },
    },
    { workspaceId: options.workspaceId },
  );
  if (result.unchanged) throw new Error('shapedText: compose returned unchanged without a current value');
  return result.value;
}
