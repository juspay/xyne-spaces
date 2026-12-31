import { z } from 'zod';
import type { StepType } from '../types/step-types';
import type { AutomationContext } from '../types/context';
import type { AutomationStepConfig } from '../types/automation-config';
import type { BranchKey } from '../engine/pause-step';
import { StepCategory } from '../types/categories';

export interface ControlFlowExecutionContext {
  walkBranch(
    steps: AutomationStepConfig[],
    context: AutomationContext,
    branchKey: BranchKey,
  ): Promise<void>;
}

export enum StepKind {
  ACTION = 'action',
  CONTROL = 'control',
}

export abstract class BaseStep<
  TConfig extends z.ZodSchema,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> {
  abstract readonly kind: StepKind;
  abstract readonly type: StepType;
  abstract readonly configSchema: TConfig;
  abstract readonly name: string;
  abstract readonly description: string;
  abstract readonly outputSchema: z.ZodSchema;
  abstract readonly category: StepCategory;
  readonly icon?: string;

  validate(config: unknown): z.infer<TConfig> {
    return this.configSchema.parse(config);
  }

  redactInput?(input: Record<string, unknown>): Record<string, unknown>;

  declare readonly __outputPhantom?: TOutput;
}

export abstract class BaseActionStep<
  TConfig extends z.ZodSchema,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> extends BaseStep<TConfig, TOutput> {
  readonly kind: StepKind.ACTION = StepKind.ACTION;

  readonly mayEmit?: readonly string[];

  /**
   * Top-level config fields that may hold UnreadableString text: a template there that uses a sealed
   * trigger field (`{{trigger.email.subject}}` / `.body`) arrives as one UnreadableString. In any
   * other field those refs resolve to empty.
   */
  readonly unreadableTextFields?: readonly string[];

  /**
   * Who runs the step's work as the automations app (steps/automations-app.ts):
   * - 'executor' (default): the executor runs `execute` / `onResume` inside the app's run, so every
   *   query is held to what the app or the automation's author may do.
   * - 'step': the step opens the run itself, around its own writes, and keeps writes that belong to
   *   other people (their notifications, mention activities) outside it.
   */
  readonly appRun: 'executor' | 'step' = 'executor';

  abstract execute(config: z.infer<TConfig>, context: AutomationContext): Promise<TOutput>;

  onResume?(
    rowData: Record<string, unknown>,
    config: z.infer<TConfig>,
    context: AutomationContext,
  ): Promise<TOutput>;
}

export abstract class BaseControlFlowStep<
  TConfig extends z.ZodSchema,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> extends BaseStep<TConfig, TOutput> {
  readonly kind: StepKind.CONTROL = StepKind.CONTROL;
  abstract readonly category: StepCategory.CONTROL;

  abstract execute(
    config: z.infer<TConfig>,
    context: AutomationContext,
    ctx: ControlFlowExecutionContext,
  ): Promise<TOutput>;
}
