import { DEFAULT_PAUSE_ACTIONS, GateCategory } from '@xyne/workflow-sdk';
import type { PauseAction, PauseFormField, PauseState, StepRecord } from '@xyne/workflow-sdk';
import { ATTACHMENT_FORMAT, isAttachment } from '@xyne/workflow-sdk/common';
import type { Attachment } from '@xyne/workflow-sdk/common';
import type { FormAnswer } from './types';

const ASKS_A_PERSON = [GateCategory.WaitingOnApprover, GateCategory.WaitingOnConsumer];

const gateActions = (pause: PauseState): readonly PauseAction[] =>
  pause.actions?.length ? pause.actions : DEFAULT_PAUSE_ACTIONS;

interface OpenQuestion {
  nodePath: string;
  pause: PauseState;
  action: PauseAction;
}

/** The question a card was posted for: the first one after it, if that one is still waiting. */
export function findQuestion(
  steps: readonly StepRecord[],
  cardPath: string,
  actionKey: string
): OpenQuestion | undefined {
  const card = steps.findIndex(({ stepName }) => stepName === cardPath);
  const question = steps.slice(card + 1).find(({ stepName, executorType, category }) => {
    const block = stepName.slice(0, stepName.lastIndexOf('/') + 1);
    const isQuestion = category && ASKS_A_PERSON.includes(category) && executorType !== 'conditional';
    return isQuestion && cardPath.startsWith(block);
  });
  if (card < 0 || !question?.data) {
    return undefined;
  }
  const { pauseState: pause } = JSON.parse(question.data) as { pauseState?: PauseState };
  const action = pause && gateActions(pause).find((a) => a.key === actionKey);
  return action && { nodePath: question.stepName, pause, action };
}

export function chosenLabel(pause: PauseState, action: PauseAction): string | undefined {
  const waysOn = gateActions(pause).filter((a) => !a.abort);
  const wasAChoice = action.abort || waysOn.length > 1;
  return wasAChoice ? action.label : undefined;
}

interface SchemaProperty {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: unknown[];
  accept?: string[];
  items?: SchemaProperty;
  minItems?: number;
}

export function triggerFields(inputSchema: Record<string, unknown>): PauseFormField[] {
  const properties = (inputSchema['properties'] ?? {}) as Record<string, SchemaProperty>;
  const required = (inputSchema['required'] ?? []) as string[];

  return Object.entries(properties).flatMap(([name, prop]): PauseFormField[] => {
    const needsAnItem = (prop.minItems ?? 0) > 0;
    const field = {
      name,
      label: prop.title || name,
      required: required.includes(name) || needsAnItem,
      description: prop.description,
    };
    const isList = prop.type === 'array';
    const file = isList ? prop.items : prop;
    if (file?.format === ATTACHMENT_FORMAT) {
      return [{ ...field, type: 'attachment', multiple: isList, accept: file.accept }];
    }
    if (prop.enum) {
      const options = prop.enum.map((value) => ({ label: String(value), value: String(value) }));
      return [{ ...field, type: 'select', options }];
    }
    switch (prop.type) {
      case 'array':
      case 'object':
        return [];
      case 'boolean':
        return [{ ...field, type: 'checkbox' }];
      case 'number':
      case 'integer':
        return [{ ...field, type: 'number' }];
      default: {
        const isLong = prop.format === 'textarea' || prop.format === 'markdown';
        return [{ ...field, type: isLong ? 'textarea' : 'text' }];
      }
    }
  });
}

function typedValue(field: PauseFormField, text: string): string | number | boolean {
  switch (field.type) {
    case 'number':
      return Number(text);
    case 'checkbox':
      return text === 'true';
    default:
      return text;
  }
}

function shownValue(field: PauseFormField, text: string): string {
  switch (field.type) {
    case 'checkbox':
      return text === 'true' ? 'Yes' : 'No';
    case 'select':
      return field.options.find((option) => option.value === text)?.label ?? text;
    default:
      return text;
  }
}

export function readForm(
  fields: readonly PauseFormField[],
  answers: Record<string, unknown>,
  checkRequired: boolean
): { values: Record<string, unknown>; shown: FormAnswer[]; files: Attachment[] } {
  const values: Record<string, unknown> = {};
  const shown: FormAnswer[] = [];
  const files: Attachment[] = [];
  for (const field of fields) {
    if (field.type === 'attachment') {
      const attached = [answers[field.name] ?? []].flat();
      if (!attached.every(isAttachment)) {
        throw new Error(`"${field.label}" holds something that is not an uploaded file`);
      }
      if (attached.length > 0) {
        values[field.name] = field.multiple ? attached : attached[0];
        files.push(...attached);
      }
    } else {
      const text = String(answers[field.name] ?? '').trim();
      if (text) {
        values[field.name] = typedValue(field, text);
        shown.push({ label: field.label, value: shownValue(field, text) });
      }
    }
    if (checkRequired && field.required && !(field.name in values)) {
      throw new Error(`"${field.label}" is required`);
    }
  }
  return { values, shown, files };
}
