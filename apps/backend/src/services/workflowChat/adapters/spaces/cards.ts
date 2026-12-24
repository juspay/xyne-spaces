import crypto from 'node:crypto';
import type { FlowComponent, FlowDefinition } from '@xyne/shared';
import { formatValidationErrors, validateFlowDefinition } from '@xyne/shared';
import { promptLines } from '@xyne/workflow-sdk';
import type { PauseAction, PauseFormField } from '@xyne/workflow-sdk';
import {
  SEVERITY_STRIPE,
  emptyFlowState,
  withColorStripe,
  type AlertSeverity,
} from '@/apps/controllers/alertWebhookShared';
import { gateActions } from '../../core/forms';
import type { ChatAnswer, ChatFailedRun, ChatGate, ChatWorkflow } from '../../core/types';

export const ACTION_PREFIX = 'workflow-chat:';
export const PICK_ACTION = `${ACTION_PREFIX}pick:`;
export const START_ACTION = `${ACTION_PREFIX}start:`;
export const GATE_ACTION = `${ACTION_PREFIX}gate:`;
export const RERUN_ACTION = `${ACTION_PREFIX}rerun`;

/** A longer section (a whole PRD, a diff) is left to the run page. */
const MAX_SECTION = 500;

const component = (
  type: FlowComponent['type'],
  props: Record<string, unknown>,
  children?: FlowComponent[]
): FlowComponent => ({
  id: crypto.randomUUID(),
  type,
  props,
  ...(children ? { children } : {}),
});

const text = (content: string, props: Record<string, unknown> = {}): FlowComponent =>
  component('text', { content, ...props });

const button = (label: string, actionId: string, variant: string): FlowComponent =>
  component('button', { label, variant, action: { type: 'submit', actionId } });

const link = (href: string, label: string): FlowComponent =>
  component('link', { href, label, external: true });

/** A card's state: what it says, and the colour and text tone the backend's alert cards give that state. */
interface Status {
  label: string;
  severity: AlertSeverity;
}
const TEXT_TONE: Record<AlertSeverity, string> = {
  ok: 'success',
  warning: 'warning',
  critical: 'danger',
  info: 'muted',
};

/** A thread card: its status first, then its body, behind a stripe in the status's colour. */
function statusCard(
  title: string,
  status: Status,
  body: FlowComponent[],
  data: Record<string, unknown>,
  fields: readonly PauseFormField[] = []
): FlowDefinition {
  const state = text(status.label, { variant: TEXT_TONE[status.severity], size: 'sm', bold: true });
  const striped = withColorStripe(crypto.randomUUID(), [state, ...body], SEVERITY_STRIPE[status.severity]);
  return card(title, [striped], data, fields);
}

/** A quiet label over its value. */
const labelled = (label: string, value: string): FlowComponent[] => [
  text(label, { variant: 'muted', size: 'sm' }),
  text(value),
];

function card(
  title: string,
  components: FlowComponent[],
  data: Record<string, unknown>,
  fields: readonly PauseFormField[] = []
): FlowDefinition {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if ('defaultValue' in field && field.defaultValue !== undefined) {
      values[field.name] = String(field.defaultValue);
    }
  }
  return {
    version: '2.0',
    screenId: crypto.randomUUID(),
    ...(title ? { title } : {}),
    components,
    data,
    state: { ...emptyFlowState(), values },
  };
}

function fieldComponent(field: PauseFormField): FlowComponent {
  const common = {
    name: field.name,
    label: field.label,
    required: field.required,
    placeholder: ('placeholder' in field && field.placeholder) || field.description,
  };
  switch (field.type) {
    case 'textarea':
      return component('textarea', { ...common, rows: field.rows ?? 4 });
    case 'select':
      return component('dropdown', {
        ...common,
        options: field.options.map(({ label, value }) => ({ label, value })),
      });
    case 'checkbox':
      return component('dropdown', {
        ...common,
        options: [
          { label: 'Yes', value: 'true' },
          { label: 'No', value: 'false' },
        ],
      });
    case 'attachment':
      return text(`${field.label}: add files on the run page.`, { variant: 'muted' });
    default:
      return component('input', { ...common, type: field.type });
  }
}

export function pickerCard(
  workflows: readonly ChatWorkflow[],
  data: Record<string, unknown>
): FlowDefinition {
  const rows = workflows.map((workflow) =>
    component('card', {}, [
      component('heading', { content: workflow.name, level: 4 }),
      ...(workflow.summary ? [text(workflow.summary, { variant: 'muted', size: 'sm' })] : []),
      button('Choose', `${PICK_ACTION}${workflow.id}`, 'outline'),
    ])
  );
  const empty = text('No workflow you can run is attached to this app.');
  return card('Run a workflow', rows.length > 0 ? rows : [empty], data);
}

export function startCard(workflow: ChatWorkflow, data: Record<string, unknown>): FlowDefinition {
  return card(
    `Run ${workflow.name}`,
    [
      ...workflow.fields.map(fieldComponent),
      button('Start', `${START_ACTION}${workflow.id}`, 'primary'),
    ],
    data
  );
}

const buttonVariant = (action: PauseAction): string => {
  if (action.style === 'danger' || action.abort) {
    return 'destructive';
  }
  return action.style === 'primary' ? 'primary' : 'outline';
};

/** Most files of a diff a card draws, and the longest one; the rest stay on the run page. */
const MAX_DIFF_FILES = 8;
const MAX_PATCH = 20_000;

/** A unified diff as the dashboard's diff components, one per file, and a line for what was left out. */
function diffComponents(diff: string): FlowComponent[] {
  const patches = diff
    .split(/^(?=diff --git )/m)
    .filter((patch) => patch.startsWith('diff --git '));
  const drawn = patches
    .filter((patch) => patch.length <= MAX_PATCH)
    .slice(0, MAX_DIFF_FILES)
    .flatMap((patch) => {
      const path = /^diff --git a\/.+? b\/(.+)$/m.exec(patch)?.[1];
      return path ? [component('diff', { path, patch })] : [];
    });
  const leftOut = patches.length - drawn.length;
  const more = `${leftOut} more file(s), too many or too long to show here: see the run page.`;
  return leftOut > 0 ? [...drawn, text(more, { variant: 'muted', size: 'sm' })] : drawn;
}

/** The gate's card. With `answer`, what was sent takes the place of the form and buttons. */
export function gateCard(
  { pause, runUrl, executionId, nodePath }: ChatGate,
  answer?: ChatAnswer
): FlowDefinition {
  const prompt = promptLines(pause).filter((line) => line.trim());
  const fields = pause.form?.fields ?? [];
  const actions = gateActions(pause);

  const sections = (pause.display ?? []).flatMap(({ label, value }) => {
    const content = typeof value === 'string' ? value.trim() : JSON.stringify(value ?? '');
    if (content.startsWith('diff --git ')) {
      return diffComponents(content);
    }
    if (!content || content.length > MAX_SECTION || prompt.join('\n').includes(content)) {
      return [];
    }
    return labelled(label, content);
  });

  const form = [
    ...fields.map(fieldComponent),
    component(
      'row',
      {},
      actions.map((a) => button(a.label, `${GATE_ACTION}${a.key}`, buttonVariant(a)))
    ),
  ];

  const answered = answer
    ? [
        ...(answer.fields.length > 0
          ? [{ ...component('divider', {}), style: { margin: '0' } }]
          : []),
        ...answer.fields.flatMap(({ label, value }) => labelled(label, value)),
      ]
    : form;
  const body = [...prompt.map((line) => text(line)), ...sections, ...answered, link(runUrl, 'Open the run')];
  const status: Status = answer
    ? { label: answer.status, severity: 'ok' }
    : { label: 'Needs your answer', severity: 'warning' };
  const title = pause.reason || 'The run is waiting for you';
  return statusCard(title, status, body, { executionId, nodePath }, fields);
}

export function failureCard(run: ChatFailedRun): FlowDefinition {
  const step = run.failedStep ? `*${run.failedStep}*` : 'the failed step';
  const body = [
    ...(run.reason ? [text(run.reason.slice(0, MAX_SECTION))] : []),
    text(`Everything before ${step} is kept.`, { variant: 'muted', size: 'sm' }),
    button(`Run again from ${run.failedStep ?? 'the failed step'}`, RERUN_ACTION, 'primary'),
    link(run.runUrl, 'Open the run'),
  ];
  const title = run.failedStep ? `The run failed at ${run.failedStep}` : 'The run failed';
  return statusCard(title, { label: 'Failed', severity: 'critical' }, body, {
    executionId: run.executionId,
  });
}

/** A card as a workflow writes it in a step's config: the parts of a FlowJSON screen it decides. */
export interface WorkflowCard {
  title?: string | undefined;
  components: Record<string, unknown>[];
  data?: Record<string, unknown> | undefined;
}

/** Gives every component an id, which a workflow's author need not invent. */
const withIds = (parts: Record<string, unknown>[]): FlowComponent[] =>
  parts.map((part) => ({
    ...part,
    id: typeof part['id'] === 'string' ? part['id'] : crypto.randomUUID(),
    ...(Array.isArray(part['children'])
      ? { children: withIds(part['children'] as Record<string, unknown>[]) }
      : {}),
  })) as FlowComponent[];

/**
 * A workflow's own card as a FlowJSON screen, checked as the apps chat API checks one. `fallback`
 * is the text previews and notifications show for it.
 */
export function workflowCard(flow: WorkflowCard, fallback: string): FlowDefinition {
  const data = { fallbackText: fallback, ...flow.data };
  const definition = card(flow.title ?? '', withIds(flow.components), data);
  const checked = validateFlowDefinition(definition);
  if (!checked.success) {
    throw new Error(`Invalid flowJSON: ${formatValidationErrors(checked).join('; ')}`);
  }
  return checked.data as FlowDefinition;
}
