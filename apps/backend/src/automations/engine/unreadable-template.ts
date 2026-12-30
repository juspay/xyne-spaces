import { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { unreadableJson, unreadableTextValue } from '@/services/llm/unreadablePrompt';
import type { AutomationContext } from '../types/context';

/**
 * A template whose `{{...}}` refs resolved to UnreadableString text (an email's subject / body): its literal
 * parts and the UnreadableStrings, kept apart. finishUnreadableConfig turns it into one UnreadableString for a
 * step field that sends UnreadableString text, and into its literal text (UnreadableString parts empty) anywhere else.
 */
export class UnreadableTemplate {
  constructor(readonly parts: readonly (string | UnreadableString | JsonPart)[]) {}
}

/** An object or list with UnreadableString text in it, placed in a template as its JSON text. */
export class JsonPart {
  constructor(readonly value: unknown) {}
}

async function templateText(template: UnreadableTemplate, workspaceId: string): Promise<string | UnreadableString> {
  const parts = await Promise.all(template.parts.map(part => (part instanceof JsonPart ? unreadableJson(part.value, { workspaceId }) : part)));
  return unreadableTextValue(parts, { workspaceId });
}

/** The trigger fields that are UnreadableStrings: never in the stored payload, read again for a step that can send them. */
const UNREADABLE_EMAIL_REFS = ['trigger.email.subject', 'trigger.email.body'];

/**
 * `context` with the trigger email's UnreadableString subject / body in it, when one of the step's
 * `unreadableTextFields` refers to them; else `context` as it is. In memory only: the stored payload
 * keeps them null.
 */
export async function withUnreadableEmailText(
  config: Record<string, unknown>,
  context: AutomationContext,
  unreadableTextFields: readonly string[] | undefined,
): Promise<AutomationContext> {
  if (!unreadableTextFields?.length) return context;
  const refersToEmail = unreadableTextFields.some(field => {
    const raw = JSON.stringify(config[field] ?? '');
    return UNREADABLE_EMAIL_REFS.some(ref => raw.includes(ref));
  });
  if (!refersToEmail) return context;
  const trigger = context.trigger as unknown as Record<string, unknown>;
  const email = trigger.email as Record<string, unknown> | undefined;
  if (!email || typeof email.id !== 'string') return context;
  const row = await db.email.findUnique({ where: { id: email.id }, select: { subject: true, body: true } });
  if (!row) return context;
  return {
    ...context,
    trigger: { ...trigger, email: { ...email, subject: row.subject, body: row.body } } as unknown as AutomationContext['trigger'],
  };
}

/**
 * A resolved step config with its UnreadableString text settled: in a top-level `unreadableTextFields` field a
 * UnreadableTemplate becomes one UnreadableString (joinText compose) and an UnreadableString stays; anywhere
 * else an UnreadableTemplate is its literal text and an UnreadableString is null, as before. `unreadable` lists
 * the fields that hold an UnreadableString (the caller validates them as text and puts them back).
 */
export async function finishUnreadableConfig(
  resolved: Record<string, unknown>,
  unreadableTextFields: readonly string[],
  workspaceId: string,
): Promise<{ config: Record<string, unknown>; unreadable: Record<string, UnreadableString> }> {
  const unreadable: Record<string, UnreadableString> = {};
  const config: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(resolved)) {
    if (unreadableTextFields.includes(key) && (value instanceof UnreadableTemplate || value instanceof UnreadableString)) {
      const settled = value instanceof UnreadableTemplate ? await templateText(value, workspaceId) : value;
      if (settled instanceof UnreadableString) unreadable[key] = settled;
      config[key] = settled;
    } else {
      config[key] = plainOnly(value);
    }
  }
  return { config, unreadable };
}

/** `value` with UnreadableString text dropped: an UnreadableTemplate as its literal text, an UnreadableString as null. */
function plainOnly(value: unknown): unknown {
  if (value instanceof UnreadableTemplate) return value.parts.filter((p): p is string => typeof p === 'string').join('');
  if (value instanceof UnreadableString) return null;
  if (Array.isArray(value)) return value.map(plainOnly);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainOnly(v)]));
  }
  return value;
}
