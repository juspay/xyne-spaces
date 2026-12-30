import crypto from 'node:crypto';
import type { FlowComponent, FlowDefinition } from '@xyne/shared';
import { formatValidationErrors, validateFlowDefinition } from '@xyne/shared';
import type { PauseFormField } from '@xyne/workflow-sdk';
import { z } from 'zod/v3';
import {
  SEVERITY_STRIPE,
  emptyFlowState,
  truncate,
  withColorStripe,
} from '@/apps/controllers/alertWebhookShared';
import type { ChatFailedRun, ChatWorkflow } from '../../core/types';

export const WORKFLOW_APP_ID = 'workflow';

const ACTION_PREFIX = 'workflow-chat:';
export const PICK_ACTION = `${ACTION_PREFIX}pick:`;
export const START_ACTION = `${ACTION_PREFIX}start:`;
export const ANSWER_ACTION = `${ACTION_PREFIX}gate:`;
export const RERUN_ACTION = `${ACTION_PREFIX}rerun`;

const MAX_REASON_LENGTH = 500;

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

const card = (
  title: string | undefined,
  components: FlowComponent[],
  data: Record<string, unknown>,
  values: Record<string, unknown> = {}
): FlowDefinition => ({
  version: '2.0',
  screenId: crypto.randomUUID(),
  title,
  components,
  data,
  state: { ...emptyFlowState(), values },
});

function fieldComponent(field: PauseFormField): FlowComponent {
  const common = {
    name: field.name,
    label: field.label,
    required: field.required,
    placeholder: ('placeholder' in field && field.placeholder) || field.description,
  };
  switch (field.type) {
    case 'textarea':
      return component('textarea', { ...common, rows: field.rows });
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
      return component('workflow_files', {
        name: field.name,
        label: field.label,
        required: field.required,
        multiple: field.multiple,
        accept: field.accept,
      });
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
  const empty = text('There is no workflow you can run.');
  return card('Run a workflow', rows.length > 0 ? rows : [empty], data);
}

export function startCard(
  workflow: ChatWorkflow,
  data: Record<string, unknown>,
  values: Record<string, unknown>
): FlowDefinition {
  const form = [
    ...workflow.fields.map(fieldComponent),
    button('Start', `${START_ACTION}${workflow.id}`, 'primary'),
  ];
  return card(`Run ${workflow.name}`, form, data, values);
}

export function failureCard({ executionId, runUrl, reason, failedStep }: ChatFailedRun): FlowDefinition {
  const body = [
    text('Failed', { variant: 'danger', size: 'sm', bold: true }),
    ...(reason ? [text(truncate(reason, MAX_REASON_LENGTH))] : []),
    ...(failedStep
      ? [
          text(`Everything before ${failedStep} is kept.`, { variant: 'muted', size: 'sm' }),
          button(`Run again from ${failedStep}`, RERUN_ACTION, 'primary'),
        ]
      : []),
    link(runUrl, 'Open the run'),
  ];
  const title = failedStep ? `The run failed at ${failedStep}` : 'The run failed';
  const striped = withColorStripe(crypto.randomUUID(), body, SEVERITY_STRIPE.critical);
  return card(title, [striped], { executionId });
}

export const workflowCardSchema = z.object({
  title: z.string().optional(),
  components: z.array(z.record(z.unknown())).min(1),
  data: z.record(z.unknown()).optional(),
  values: z.record(z.unknown()).optional(),
});
export type WorkflowCard = z.infer<typeof workflowCardSchema>;

function connect(part: Record<string, unknown>): FlowComponent {
  const { props = {}, children, ...rest } = part as Partial<FlowComponent>;
  const { action } = props as { action?: { type?: string; actionId?: string } };
  const answers = action?.type === 'submit';
  return {
    id: crypto.randomUUID(),
    ...rest,
    props: answers
      ? { ...props, action: { ...action, actionId: `${ANSWER_ACTION}${action.actionId}` } }
      : props,
    ...(children ? { children: children.map((child) => connect({ ...child })) } : {}),
  } as FlowComponent;
}

export function workflowCard(
  { title, components, data, values }: WorkflowCard,
  postedBy: { executionId: string; nodePath: string },
  fallbackText?: string
): FlowDefinition {
  const cardData = { fallbackText, ...data, ...postedBy };
  const checked = validateFlowDefinition(card(title, components.map(connect), cardData, values));
  if (!checked.success) {
    throw new Error(`Invalid flowJSON: ${formatValidationErrors(checked).join('; ')}`);
  }
  return checked.data as FlowDefinition;
}
