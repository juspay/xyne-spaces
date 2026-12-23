import { DEFAULT_PAUSE_ACTIONS } from '@xyne/workflow-sdk';
import type { PauseAction, PauseFormField, PauseState } from '@xyne/workflow-sdk';
import type { FormAnswer } from './types';

export const gateActions = (pause: PauseState): readonly PauseAction[] =>
  pause.actions?.length ? pause.actions : DEFAULT_PAUSE_ACTIONS;

/** The pressed button's label, when it was a choice: a lone "Send answers" says nothing. */
export function chosenLabel(pause: PauseState, action: PauseAction): string | undefined {
  const waysOn = gateActions(pause).filter((a) => !a.abort);
  return action.abort || waysOn.length > 1 ? action.label : undefined;
}

interface SchemaProperty {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: unknown[];
}

/** A workflow's start form as gate form fields, so both are drawn and read the same way. */
export function triggerFields(inputSchema: Record<string, unknown>): PauseFormField[] {
  const properties = (inputSchema['properties'] ?? {}) as Record<string, SchemaProperty>;
  const required = (inputSchema['required'] ?? []) as string[];

  return Object.entries(properties).flatMap(([name, prop]): PauseFormField[] => {
    const field = {
      name,
      label: prop.title || name,
      required: required.includes(name),
      ...(prop.description ? { description: prop.description } : {}),
    };
    if (prop.enum) {
      const options = prop.enum.map((value) => ({ label: String(value), value: String(value) }));
      return [{ ...field, type: 'select', options }];
    }
    switch (prop.type) {
      case 'array':
      case 'object':
        return []; // cannot be typed into a card (`chat`, which the start fills in, is one)
      case 'boolean':
        return [{ ...field, type: 'checkbox' }];
      case 'number':
      case 'integer':
        return [{ ...field, type: 'number' }];
      default:
        return [
          {
            ...field,
            type: prop.format === 'textarea' || prop.format === 'markdown' ? 'textarea' : 'text',
          },
        ];
    }
  });
}

/** Typed values from a card's answers, and the same answers as they are shown back. */
export function readForm(
  fields: readonly PauseFormField[],
  answers: Record<string, unknown>,
  checkRequired: boolean
): { values: Record<string, unknown>; shown: FormAnswer[] } {
  const values: Record<string, unknown> = {};
  const shown: FormAnswer[] = [];
  for (const field of fields) {
    if (field.type === 'attachment') {
      continue;
    }
    const text = String(answers[field.name] ?? '').trim();
    if (!text) {
      if (checkRequired && field.required) {
        throw new Error(`"${field.label}" is required`);
      }
      continue;
    }
    let value = text;
    if (field.type === 'number') {
      values[field.name] = Number(text);
    } else if (field.type === 'checkbox') {
      values[field.name] = text === 'true';
      value = text === 'true' ? 'Yes' : 'No';
    } else {
      values[field.name] = text;
      if (field.type === 'select') {
        value = field.options.find((option) => option.value === text)?.label ?? text;
      }
    }
    shown.push({ label: field.label, value });
  }
  return { values, shown };
}

export const answerLines = (shown: readonly FormAnswer[]): string[] =>
  shown.map(({ label, value }) => `**${label}:** ${value}`);
