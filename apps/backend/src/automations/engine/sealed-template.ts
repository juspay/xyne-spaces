import { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { sealedTextValue } from '@/services/llm/sealedPrompt';
import type { AutomationContext } from '../types/context';

/**
 * A template whose `{{...}}` refs resolved to sealed text (an email's subject / body): its literal
 * parts and the sealed values, kept apart. finishSealedConfig turns it into one sealed value for a
 * step field that sends sealed text, and into its literal text (sealed parts empty) anywhere else.
 */
export class SealedTemplate {
  constructor(readonly parts: readonly (string | UnreadableString)[]) {}
}

/** The trigger fields that are sealed: never in the stored payload, read again for a step that can send them. */
const SEALED_EMAIL_REFS = ['trigger.email.subject', 'trigger.email.body'];

/**
 * `context` with the trigger email's sealed subject / body in it, when one of the step's
 * `sealedTextFields` refers to them; else `context` as it is. In memory only: the stored payload
 * keeps them null.
 */
export async function withSealedEmailText(
  config: Record<string, unknown>,
  context: AutomationContext,
  sealedTextFields: readonly string[] | undefined,
): Promise<AutomationContext> {
  if (!sealedTextFields?.length) return context;
  const refersToEmail = sealedTextFields.some(field => {
    const raw = JSON.stringify(config[field] ?? '');
    return SEALED_EMAIL_REFS.some(ref => raw.includes(ref));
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
 * A resolved step config with its sealed text settled: in a top-level `sealedTextFields` field a
 * SealedTemplate becomes one sealed value (joinText compose) and a sealed value stays; anywhere
 * else a SealedTemplate is its literal text and a sealed value is null, as before. `sealed` lists
 * the fields that hold a sealed value (the caller validates them as text and puts them back).
 */
export async function finishSealedConfig(
  resolved: Record<string, unknown>,
  sealedTextFields: readonly string[],
  workspaceId: string,
): Promise<{ config: Record<string, unknown>; sealed: Record<string, UnreadableString> }> {
  const sealed: Record<string, UnreadableString> = {};
  const config: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(resolved)) {
    if (sealedTextFields.includes(key) && (value instanceof SealedTemplate || value instanceof UnreadableString)) {
      const settled = value instanceof SealedTemplate ? await sealedTextValue([...value.parts], { workspaceId }) : value;
      if (settled instanceof UnreadableString) sealed[key] = settled;
      config[key] = settled;
    } else {
      config[key] = plainOnly(value);
    }
  }
  return { config, sealed };
}

/** `value` with sealed text dropped: a SealedTemplate as its literal text, a sealed value as null. */
function plainOnly(value: unknown): unknown {
  if (value instanceof SealedTemplate) return value.parts.filter((p): p is string => typeof p === 'string').join('');
  if (value instanceof UnreadableString) return null;
  if (Array.isArray(value)) return value.map(plainOnly);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainOnly(v)]));
  }
  return value;
}
