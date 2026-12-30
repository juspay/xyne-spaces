import { finishUnreadableConfig, withUnreadableEmailText } from './unreadable-template';
import { assertAgentTextAllowed } from './agent-text';
import { resolveAutomationPath } from './variable-resolver';
import type { z } from 'zod';
import { type Workflow } from '@prisma/client';
import { repositories } from '@/database/repositories';
import {
  persistAutomationPauseState,
  persistAutomationState,
  getAutomationPauseState,
} from '@/database/repositories/workflowExecutionStateUtils';
import { AutomationStatus, AutomationRunStatus } from '../types/status';
import type { AutomationStepConfig } from '../types/automation-config';
import type { AutomationContext } from '../types/context';
import type { TriggerType } from '../types/trigger-types';
import type { StepType } from '../types/step-types';
import { CONTROL_FLOW_STEP_TYPES, ControlFlowStepType } from '../types/known-types';
import type { StepRegistry } from '../steps/step-registry';
import { BaseActionStep, BaseControlFlowStep, StepKind } from '../steps/base-step';
import { VariableResolver, stripNullForOptionalKeys } from './variable-resolver';
import { openStepSecretHeaders } from './webhook-step-encryption';
import { authorCanSeeChannel, isActiveWorkspaceAuthor } from '../util/author-access';
import { VARIABLE_REF_REGEX } from '../types/automation-config';
import { automationContextStorage } from './automation-context-storage';
import {
  PauseStep,
  branchKeyEquals,
  branchKeyToString,
  type BranchKey,
  type PauseBranchSegment,
} from './pause-step';
import {
  isExecutableAutomationWorkflowType,
  mayDrainInFlight,
  parseAutomationConfig,
  parseAutomationMetadata,
  readAutomationMeta,
} from '../types/workflow-adapter';
import { triggerRegistry } from '../triggers/trigger-registry';
import { logger } from '@/utils/logger';
import type { Db } from '@/database/db';

/** What an UnreadableString config value is validated as (non-empty text). */
const UNREADABLE_TEXT_PLACEHOLDER = 'unreadable';

type WalkResult =
  | { kind: 'completed' }
  | { kind: 'paused'; atIndex: number; externalRef: string | undefined };

interface PreparedRun {
  ctx: AutomationContext;
  chain: readonly string[];
  startIndex: number;
  label: 'STARTED' | 'RESUMED';
  resumeAtIndex?: number;
  resumeBranchPath?: readonly PauseBranchSegment[];
}

function readPauseBranchPath(context: AutomationContext): readonly PauseBranchSegment[] {
  return context.__pauseBranchPath ?? [];
}

function writePauseBranchPath(
  context: AutomationContext,
  path: readonly PauseBranchSegment[],
): void {
  if (path.length === 0) delete context.__pauseBranchPath;
  else context.__pauseBranchPath = [...path];
}

const EXTERNAL_WAIT_STATUS = 'EXTERNAL_WAIT';

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseStepIndexFromName(name: string): number | null {
  const m = /^step_(\d+)$/.exec(name);
  if (!m) return null;
  const n = Number.parseInt(m[1] as string, 10);
  return Number.isInteger(n) ? n : null;
}

interface BranchOwnerConfig {
  if_true?: unknown[];
  if_false?: unknown[];
  default?: unknown[];
  cases?: { steps?: unknown[] }[];
}

function resolveBranchSteps(
  config: BranchOwnerConfig,
  branchKey: BranchKey,
): AutomationStepConfig[] | null {
  switch (branchKey.kind) {
    case 'if_true':
      return (config.if_true as AutomationStepConfig[] | undefined) ?? null;
    case 'if_false':
      return (config.if_false as AutomationStepConfig[] | undefined) ?? null;
    case 'default':
      return (config.default as AutomationStepConfig[] | undefined) ?? null;
    case 'case':
      return (config.cases?.[branchKey.index]?.steps as AutomationStepConfig[] | undefined) ?? null;
  }
}

export class AutomationExecutor {
  private readonly resolver: VariableResolver;

  constructor(
    private readonly prisma: Db,
    private readonly stepRegistry: StepRegistry,
    options: {
      variableResolver?: VariableResolver;
    } = {},
  ) {
    this.resolver = options.variableResolver ?? new VariableResolver();
  }

  async runExecution(executionId: string): Promise<unknown> {
    const existing = await this.prisma.workflowExecution.findUnique({
      where: { id: executionId },
    });
    if (!existing) {
      logger.warn(`[automations] runExecution: row ${executionId} not found, dropping`);
      return undefined;
    }
    if (!isExecutableAutomationWorkflowType(existing.workflowType)) {
      logger.warn(
        `[automations] runExecution: row ${executionId} workflowType=${existing.workflowType ?? '∅'} — not an automation, dropping`,
      );
      return undefined;
    }

    const workflow = await repositories.workflows.findById(existing.workflowId);
    if (!workflow) {
      await this.prisma.workflowExecution.update({
        where: { id: executionId },
        data: { status: AutomationRunStatus.CANCELLED },
      });
      logger.warn(
        `[automations] runExecution: workflow ${existing.workflowId} missing — run ${executionId} CANCELLED`,
      );
      return undefined;
    }
    if (workflow.status !== AutomationStatus.ACTIVE && !mayDrainInFlight(workflow)) {
      await this.prisma.workflowExecution.update({
        where: { id: executionId },
        data: { status: AutomationRunStatus.CANCELLED },
      });
      logger.info(
        `[automations] runExecution: workflow ${workflow.id} is ${workflow.status} (no longer live) — run ${executionId} CANCELLED`,
      );
      return undefined;
    }

    const config = parseAutomationConfig(workflow.context);
    const metadata = parseAutomationMetadata(workflow.metadata);

    const isResume = existing.status === EXTERNAL_WAIT_STATUS;
    const isFresh =
      existing.status === AutomationRunStatus.PENDING ||
      existing.status === AutomationRunStatus.SCHEDULED;
    if (!isFresh && !isResume) {
      logger.warn(
        `[automations] runExecution: row ${executionId} status=${existing.status} — no handler, skipping`,
      );
      return undefined;
    }

    const prep = await this.prepareRun(executionId, workflow, config, metadata, isResume);
    if (!prep) return undefined;
    return this.commitAndRun(executionId, workflow, config, prep);
  }

  private async commitAndRun(
    executionId: string,
    workflow: Workflow,
    config: ReturnType<typeof parseAutomationConfig>,
    prep: PreparedRun,
  ): Promise<unknown> {
    prep.ctx.__meta = { error: null, chain: prep.chain };
    const claimed = await this.prisma.workflowExecution.updateMany({
      where: {
        id: executionId,
        status: { in: [AutomationRunStatus.PENDING, AutomationRunStatus.SCHEDULED, EXTERNAL_WAIT_STATUS] },
      },
      data: { status: AutomationRunStatus.RUNNING },
    });
    if (claimed.count === 0) {
      logger.warn(`[automations] runExecution: row ${executionId} was already claimed — skipping`);
      return undefined;
    }
    await persistAutomationState(executionId, { context: JSON.stringify(prep.ctx) });
    logger.info(
      `[automations] run ${prep.label} runId=${executionId} automation=${workflow.id} startIndex=${prep.startIndex} steps=${config.steps.length}`,
    );
    return this.runSteps(
      executionId,
      prep.ctx,
      prep.chain,
      config.steps,
      prep.startIndex,
      prep.resumeAtIndex,
      prep.resumeBranchPath,
    );
  }

  private async prepareRun(
    executionId: string,
    workflow: Workflow,
    config: ReturnType<typeof parseAutomationConfig>,
    metadata: ReturnType<typeof parseAutomationMetadata>,
    isResume: boolean,
  ): Promise<PreparedRun | null> {
    const pauseState = await getAutomationPauseState(executionId);
    if (!pauseState?.context) {
      if (isResume) {
        throw new Error(
          `[automations] prepareRun: pause state missing or empty for resume of ${executionId}`,
        );
      }
      logger.error(
        `[automations] prepareRun: state.context unparseable for ${executionId} — marking FAILED`,
      );
      await this.prisma.workflowExecution.update({
        where: { id: executionId },
        data: { status: AutomationRunStatus.FAILED },
      });
      return null;
    }
    let initialCtx: AutomationContext;
    try {
      initialCtx = JSON.parse(pauseState.context) as AutomationContext;
    } catch {
      if (isResume) {
        throw new Error(
          `[automations] prepareRun: pause state context unparseable for resume of ${executionId}`,
        );
      }
      logger.error(
        `[automations] prepareRun: state.context unparseable for ${executionId} — marking FAILED`,
      );
      await this.prisma.workflowExecution.update({
        where: { id: executionId },
        data: { status: AutomationRunStatus.FAILED },
      });
      return null;
    }
    const chain: readonly string[] = readAutomationMeta(pauseState.context).chain;

    if (!(await isActiveWorkspaceAuthor(metadata.createdById, workflow.workspaceId))) {
      await this.prisma.workflowExecution.update({
        where: { id: executionId },
        data: { status: AutomationRunStatus.CANCELLED },
      });
      logger.warn(
        `[automations] prepareRun: author is no longer an active member — automation=${workflow.id} run=${executionId} CANCELLED`,
      );
      return null;
    }

    if (isResume) {
      const stepRows = await this.prisma.workflowStep.findMany({
        where: { workflowExecutionId: executionId },
      });
      for (const row of stepRows) {
        if (!row.stepName || !row.data) continue;
        const idx = parseStepIndexFromName(row.stepName);
        if (idx === null) continue;
        const stepConfig = config.steps[idx];
        if (!stepConfig) continue;
        const parsedRow = safeParseJson(row.data);
        if (parsedRow !== undefined && parsedRow !== null && typeof parsedRow === 'object') {
          const fromRow = parsedRow as {
            type?: StepType;
            input?: Record<string, unknown>;
            output?: unknown;
            agentTextIn?: string[];
          };
          initialCtx.steps[stepConfig.id] = {
            type: fromRow.type ?? stepConfig.type,
            ...(fromRow.input !== undefined ? { input: fromRow.input } : {}),
            output: (fromRow.output ?? {}) as Record<string, unknown>,
            ...(fromRow.agentTextIn ? { agentTextIn: fromRow.agentTextIn } : {}),
          };
        }
      }
      const pausedIndex = pauseState.currentStepIndex;
      const resumeBranchPath = readPauseBranchPath(initialCtx);
      writePauseBranchPath(initialCtx, []);
      return {
        ctx: initialCtx,
        chain,
        startIndex: pausedIndex,
        label: 'RESUMED',
        resumeAtIndex: pausedIndex,
        ...(resumeBranchPath.length > 0 ? { resumeBranchPath } : {}),
      };
    }

    const triggerType = config.trigger.type as TriggerType;
    const originalTriggerData =
      ((initialCtx.trigger as { data?: Record<string, unknown> } | undefined)?.data) ?? {};
    const triggerImpl = triggerRegistry.has(triggerType)
      ? triggerRegistry.get(triggerType)
      : null;
    const hydratedTriggerData = await this.hydrateTriggerData(
      triggerImpl,
      originalTriggerData,
      workflow.id,
    );

    const triggerChannelId = triggerChannelIdOf(hydratedTriggerData);
    if (
      triggerChannelId &&
      !(await authorCanSeeChannel(triggerChannelId, metadata.createdById, workflow.workspaceId))
    ) {
      await this.prisma.workflowExecution.update({
        where: { id: executionId },
        data: { status: AutomationRunStatus.SKIPPED },
      });
      logger.info(
        `[automations] prepareRun: author cannot see channel ${triggerChannelId} — automation=${workflow.id} run=${executionId} skipping`,
      );
      return null;
    }

    const filterConfig = (config.trigger.config ?? {}) as Record<string, unknown>;
    const filterMatch = triggerImpl
      ? triggerImpl.matchFiltersDetailed(filterConfig, {
          ...hydratedTriggerData,
          ...(await triggerImpl.prepareFilterInputs(filterConfig, hydratedTriggerData)),
        })
      : { matched: true, failed: undefined };
    if (!filterMatch.matched) {
      const skeleton = this.buildContext(
        workflow.id,
        workflow.workspaceId,
        metadata.createdById,
        triggerType,
        hydratedTriggerData,
      );
      await this.prisma.workflowExecution.update({
        where: { id: executionId },
        data: { status: AutomationRunStatus.SKIPPED },
      });
      skeleton.__meta = { error: null, chain };
      await persistAutomationState(executionId, { context: JSON.stringify(skeleton) });
      logger.info(
        `[automations] prepareRun: filter mismatched at run-time — automation=${workflow.id} run=${executionId} reason=${filterMatch.failed ?? 'unspecified'} skipping`,
      );
      return null;
    }

    const freshContext = this.buildContext(
      workflow.id,
      workflow.workspaceId,
      metadata.createdById,
      triggerType,
      hydratedTriggerData,
    );
    return { ctx: freshContext, chain, startIndex: 0, label: 'STARTED' };
  }

  private async readStepData(runId: string, stepName: string): Promise<Record<string, unknown>> {
    const row = await this.prisma.workflowStep.findUnique({
      where: { workflowExecutionId_stepName: { workflowExecutionId: runId, stepName } },
      select: { data: true },
    });
    return row?.data && typeof row.data === 'string'
      ? (safeParseJson(row.data) as Record<string, unknown> | undefined) ?? {}
      : {};
  }

  private async invokeResume(
    actionImpl: BaseActionStep<z.ZodSchema, Record<string, unknown>>,
    runId: string,
    stepName: string,
    resolvedInput: Record<string, unknown>,
    context: AutomationContext,
  ): Promise<Record<string, unknown>> {
    const rowData = await this.readStepData(runId, stepName);

    if (typeof actionImpl.onResume === 'function') {
      return actionImpl.onResume(rowData, resolvedInput, context);
    }
    const fallback = rowData['output'];
    return (fallback && typeof fallback === 'object' && !Array.isArray(fallback)
      ? (fallback as Record<string, unknown>)
      : {});
  }

  private async hydrateTriggerData(
    triggerImpl: { hydratePayload?(p: Record<string, unknown>): Promise<Record<string, unknown>> } | null,
    triggerData: Record<string, unknown>,
    automationId: string,
  ): Promise<Record<string, unknown>> {
    if (!triggerImpl || typeof triggerImpl.hydratePayload !== 'function') return triggerData;
    try {
      return await triggerImpl.hydratePayload(triggerData);
    } catch (err) {
      logger.warn(
        `[automations] hydratePayload failed for automation=${automationId}, using snapshot:`,
        err,
      );
      return triggerData;
    }
  }

  private buildContext(
    automationId: string,
    workspaceId: string,
    createdById: string,
    triggerType: TriggerType,
    triggerData: Record<string, unknown>,
  ): AutomationContext {
    const trigger = {
      type: triggerType,
      ...triggerData,
      data: triggerData,
    } as unknown as AutomationContext['trigger'];
    return {
      automation: { id: automationId, workspaceId, createdById },
      trigger,
      steps: {},
    };
  }

  private async runSteps(
    runId: string,
    context: AutomationContext,
    chain: readonly string[],
    steps: AutomationStepConfig[],
    startIndex: number,
    resumeAtIndex?: number,
    resumeBranchPath?: readonly PauseBranchSegment[],
  ): Promise<unknown> {
    const automationId = context.automation.id;
    try {
      const walkResult = await automationContextStorage.run<Promise<WalkResult>>(
        { runId, automationId, chain },
        () => this.walkSteps(steps, context, runId, startIndex, resumeAtIndex, resumeBranchPath),
      );

      if (walkResult.kind === 'paused') {
        logger.info(
          `AutomationExecutor: run ${runId} PAUSED at index=${walkResult.atIndex} (externalRef=${walkResult.externalRef ?? '∅'})`,
        );
        return undefined;
      }

      const completed = await this.prisma.workflowExecution.update({
        where: { id: runId },
        data: { status: AutomationRunStatus.COMPLETED },
      });
      context.__meta = { error: null, chain };
      await persistAutomationState(runId, {
        context: JSON.stringify(context),
        currentStepIndex: steps.length,
      });
      logger.info(`AutomationExecutor: run ${runId} COMPLETED for automation ${automationId}`);
      return completed;
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : String(err);
      await this.prisma.workflowExecution.update({
        where: { id: runId },
        data: { status: AutomationRunStatus.FAILED },
      });
      context.__meta = { error: errMessage, chain };
      await persistAutomationState(runId, {
        context: JSON.stringify(context),
      });
      logger.error(
        `AutomationExecutor: run ${runId} FAILED for automation ${automationId}: ${errMessage}`,
      );
      throw err;
    }
  }

  private async walkSteps(
    steps: AutomationStepConfig[],
    context: AutomationContext,
    runId: string,
    startIndex: number = 0,
    resumeAtIndex?: number,
    resumeBranchPath?: readonly PauseBranchSegment[],
  ): Promise<WalkResult> {
    for (let i = startIndex; i < steps.length; i++) {
      const step = steps[i] as AutomationStepConfig;
      const stepName = `step_${i}`;
      const isResuming = resumeAtIndex === i;

      if (!isResuming) {
        await this.upsertStepRow(runId, stepName, step, 'RUNNING', null);
      }

      try {
        await this.executeStep(step, context, {
          runId,
          stepName,
          isResuming,
          ...(isResuming && resumeBranchPath && resumeBranchPath.length > 0
            ? { resumeBranchPath }
            : {}),
        });

        const stepCtxEntry = context.steps[step.id];
        await this.markStepCompleted(runId, stepName, stepCtxEntry);
      } catch (err) {
        if (PauseStep.is(err)) {
          if (err.branchPath.length === 0) {
            await this.markStepWaiting(runId, stepName, context.steps[step.id], err.statePatch);
          }
          writePauseBranchPath(context, err.branchPath);
          await persistAutomationPauseState(runId, {
            context: JSON.stringify(context),
            currentStepIndex: i,
          });
          await this.prisma.workflowExecution.update({
            where: { id: runId },
            data: { status: EXTERNAL_WAIT_STATUS },
          });
          if (err.start) await this.startWaitedFor(runId, err.start, err.statePatch?.['waitsFor'], [stepName, ...err.branchPath.map(s => s.stepName)]);
          return { kind: 'paused', atIndex: i, externalRef: err.externalRef };
        }
        const errMessage = err instanceof Error ? err.message : String(err);
        await this.markStepFailed(runId, stepName, errMessage, context.steps[step.id]);
        throw err;
      }
    }
    return { kind: 'completed' };
  }

  /** Runs a parked step's `start`. A failure fails the step (and those it is nested in), then throws. */
  private async startWaitedFor(runId: string, start: () => Promise<unknown>, waitsFor: unknown, stepNames: string[]): Promise<void> {
    try {
      await start();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // This start's answer is stored already, or the step waits for a later run.
      const step = await this.readStepData(runId, stepNames[0]!);
      if (waitsFor && (step['waitsFor'] !== waitsFor || 'agentRawResult' in step)) {
        logger.warn(`[automations] run ${runId} no longer waits for this start, ignoring its failure: ${message}`);
        return;
      }
      // The answer may have come although the start reported a failure: then the run has moved on.
      const failed = await this.prisma.workflowExecution.updateMany({
        where: { id: runId, status: EXTERNAL_WAIT_STATUS },
        data: { status: AutomationRunStatus.FAILED },
      });
      if (failed.count === 0) {
        logger.warn(`[automations] run ${runId} was already resumed, ignoring a failed start: ${message}`);
        return;
      }
      for (const stepName of stepNames) {
        await this.markStepFailed(runId, stepName, message, await this.readStepData(runId, stepName));
      }
      throw err;
    }
  }

  private async walkNestedBranch(
    steps: AutomationStepConfig[],
    context: AutomationContext,
    runId: string,
    parentStepName: string,
    branchKey: BranchKey,
    resumePath: readonly PauseBranchSegment[] = [],
  ): Promise<void> {
    const [resumeHere, ...deeperResume] = resumePath;
    const resumeAt =
      resumeHere && branchKeyEquals(resumeHere.branchKey, branchKey) ? resumeHere.index : null;
    const startIndex = resumeAt ?? 0;
    const branchLabel = branchKeyToString(branchKey);

    for (let j = startIndex; j < steps.length; j++) {
      const step = steps[j] as AutomationStepConfig;
      const stepName = `${parentStepName}__${branchLabel}__step_${j}`;
      const isResuming = resumeAt === j;

      if (!isResuming) {
        await this.upsertStepRow(runId, stepName, step, 'RUNNING', null);
      }

      try {
        await this.executeStep(step, context, {
          runId,
          stepName,
          isResuming,
          ...(isResuming && deeperResume.length > 0 ? { resumeBranchPath: deeperResume } : {}),
        });
        await this.markStepCompleted(runId, stepName, context.steps[step.id]);
      } catch (err) {
        if (PauseStep.is(err)) {
          await this.markStepWaiting(runId, stepName, context.steps[step.id], err.statePatch);
          err.branchPath.unshift({ branchKey, index: j, stepName });
          throw err;
        }
        await this.markStepFailed(
          runId,
          stepName,
          err instanceof Error ? err.message : String(err),
          context.steps[step.id],
        );
        throw err;
      }
    }
  }

  private async upsertStepRow(
    runId: string,
    stepName: string,
    step: AutomationStepConfig,
    status: 'RUNNING' | 'EXTERNAL_WAIT',
    payload: unknown,
  ): Promise<void> {
    const data = payload === null ? null : JSON.stringify(payload);
    const executorType =
      CONTROL_FLOW_STEP_TYPES.has(step.type) ? 'conditional' : 'deterministic';
    const execution = await this.prisma.workflowExecution.findUnique({
      where: { id: runId },
      select: { workspaceId: true },
    });
    if (!execution?.workspaceId) {
      throw new Error(`Could not find workspaceId for workflow execution ${runId}`);
    }
    await this.prisma.workflowStep.upsert({
      where: {
        workflowExecutionId_stepName: { workflowExecutionId: runId, stepName },
      },
      create: {
        workflowExecutionId: runId,
        workspaceId: execution.workspaceId,
        stepName,
        stepExecutorType: executorType,
        status,
        ...(data ? { data } : {}),
      },
      update: {
        status,
        ...(data ? { data } : {}),
      },
    });
  }

  private async markStepCompleted(
    runId: string,
    stepName: string,
    ctxEntry: { input?: unknown; output: unknown } | undefined,
  ): Promise<void> {
    await this.prisma.workflowStep.update({
      where: {
        workflowExecutionId_stepName: { workflowExecutionId: runId, stepName },
      },
      data: {
        status: 'COMPLETED',
        data: JSON.stringify(ctxEntry ?? { output: null }),
      },
    });
  }

  private async markStepWaiting(
    runId: string,
    stepName: string,
    ctxEntry: { input?: unknown; output: unknown } | undefined,
    statePatch?: Record<string, unknown>,
  ): Promise<void> {
    const base = ctxEntry ?? { output: null };
    const merged = statePatch ? { ...base, ...statePatch } : base;
    await this.prisma.workflowStep.update({
      where: {
        workflowExecutionId_stepName: { workflowExecutionId: runId, stepName },
      },
      data: {
        status: 'EXTERNAL_WAIT',
        data: JSON.stringify(merged),
      },
    });
  }

  private async markStepFailed(
    runId: string,
    stepName: string,
    error: string,
    ctxEntry: { input?: unknown; output?: unknown } | undefined,
  ): Promise<void> {
    await this.prisma.workflowStep.update({
      where: {
        workflowExecutionId_stepName: { workflowExecutionId: runId, stepName },
      },
      data: {
        status: 'FAILED',
        data: JSON.stringify({ ...(ctxEntry ?? {}), error }),
      },
    });
  }

  private async executeStep(
    step: AutomationStepConfig,
    context: AutomationContext,
    callCtx: {
      runId: string;
      stepName: string;
      isResuming: boolean;
      resumeBranchPath?: readonly PauseBranchSegment[];
    },
  ): Promise<void> {
    const stepImpl = this.stepRegistry.get(step.type);

    if (stepImpl.kind === StepKind.CONTROL) {
      const controlImpl = stepImpl as BaseControlFlowStep<typeof stepImpl.configSchema, Record<string, unknown>>;
      const safeResult = controlImpl.configSchema.safeParse(step.config);
      if (!safeResult.success) {
        const issueList = safeResult.error.issues
          .map(i => `  ${i.path.join('.')}: ${i.message}`)
          .join('\n');
        throw new Error(
          `Step "${step.id}" (${step.type}) config validation failed:\n${issueList}`,
        );
      }
      const t0 = Date.now();

      if (callCtx.isResuming && callCtx.resumeBranchPath && callCtx.resumeBranchPath.length > 0) {
        const [segment, ...deeper] = callCtx.resumeBranchPath as [
          PauseBranchSegment,
          ...PauseBranchSegment[],
        ];
        const branchKey = segment.branchKey;
        const branchLabel = branchKeyToString(branchKey);
        const branchSteps = resolveBranchSteps(safeResult.data as BranchOwnerConfig, branchKey);
        if (!branchSteps) {
          throw new Error(
            `Step "${step.id}" (${step.type}) cannot resume: branch "${branchLabel}" no longer exists in the automation.`,
          );
        }
        logger.info(
          `[automations] step RESUME id=${step.id} type=${step.type} branch=${branchLabel} at=${segment.index}`,
        );
        await this.walkNestedBranch(
          branchSteps,
          context,
          callCtx.runId,
          callCtx.stepName,
          branchKey,
          [segment, ...deeper],
        );
        context.steps[step.id] = {
          type: step.type,
          output:
            step.type === ControlFlowStepType.SWITCH
              ? { matchedIndex: branchKey.kind === 'case' ? branchKey.index : -1 }
              : { result: branchKey.kind === 'if_true' },
        };
        logger.info(
          `[automations] step OK    id=${step.id} type=${step.type} elapsedMs=${Date.now() - t0}`,
        );
        return;
      }

      logger.info(`[automations] step START id=${step.id} type=${step.type}`);
      const output = await controlImpl.execute(safeResult.data, context, {
        walkBranch: (steps, ctx, branchKey) =>
          this.walkNestedBranch(steps, ctx, callCtx.runId, callCtx.stepName, branchKey),
      });
      context.steps[step.id] = { type: step.type, output };
      logger.info(
        `[automations] step OK    id=${step.id} type=${step.type} elapsedMs=${Date.now() - t0}`,
      );
      return;
    }

    // UnreadableString trigger text (an email's subject / body) only for the fields that can send it.
    const unreadableTextFields = (stepImpl as { unreadableTextFields?: readonly string[] }).unreadableTextFields ?? [];
    const agentTextIn = assertAgentTextAllowed(step.config as Record<string, unknown>, path => resolveAutomationPath(context, path), (stepImpl as { agentTextFields?: readonly string[] }).agentTextFields ?? unreadableTextFields);
    const { config: settledConfig, unreadable } = await finishUnreadableConfig(
      this.resolver.resolve(
        step.config,
        await withUnreadableEmailText(step.config as Record<string, unknown>, context, unreadableTextFields),
      ) as Record<string, unknown>,
      unreadableTextFields,
      context.automation.workspaceId,
    );
    // An UnreadableString is validated as the text it stands for and put back after.
    const resolvedConfig = stripNullForOptionalKeys(
      { ...settledConfig, ...Object.fromEntries(Object.keys(unreadable).map(key => [key, UNREADABLE_TEXT_PLACEHOLDER])) },
      stepImpl.configSchema,
    );

    const placeholderPath = findPlaceholderShapedValue(resolvedConfig);
    if (placeholderPath !== null) {
      throw new Error(
        `Step "${step.id}" (${step.type}): resolved value at "${placeholderPath}" is a {{...}} placeholder; payload data may not supply placeholders.`,
      );
    }

    const safeResult = stepImpl.configSchema.safeParse(resolvedConfig);
    if (!safeResult.success) {
      const issueList = safeResult.error.issues
        .map(i => `  ${i.path.join('.')}: ${i.message}`)
        .join('\n');
      throw new Error(
        `Step "${step.id}" (${step.type}) config validation failed after variable resolution:\n${issueList}`,
      );
    }

    const resolvedInput = { ...(safeResult.data as Record<string, unknown>), ...unreadable };
    const redactedInput = stepImpl.redactInput ? stepImpl.redactInput(resolvedInput) : resolvedInput;
    // The run's stored state holds no UnreadableString text.
    const persistedInput = { ...redactedInput, ...Object.fromEntries(Object.keys(unreadable).map(key => [key, null])) };
    context.steps[step.id] = { type: step.type, input: persistedInput, output: {}, ...(agentTextIn.length ? { agentTextIn } : {}) };
    const execInput =
      step.type === 'TRIGGER_WEBHOOK'
        ? {
            ...resolvedInput,
            headers: openStepSecretHeaders(
              step.config as Record<string, unknown>,
              resolvedInput['headers'] as Record<string, string> | undefined,
              await this.seriesIdFor(context.automation.id),
            ),
          }
        : resolvedInput;

    const actionImpl = stepImpl as BaseActionStep<typeof stepImpl.configSchema, Record<string, unknown>>;
    const t0 = Date.now();
    logger.info(
      `[automations] step ${callCtx.isResuming ? 'RESUME' : 'START'} id=${step.id} type=${step.type}`,
    );
    try {
      const parentStore = automationContextStorage.getStore();
      const output = await automationContextStorage.run(
        { ...parentStore!, stepName: callCtx.stepName },
        async () =>
          callCtx.isResuming
            ? this.invokeResume(actionImpl, callCtx.runId, callCtx.stepName, execInput, context)
            : actionImpl.execute(execInput, context),
      );
      context.steps[step.id] = { type: step.type, input: persistedInput, output, ...(agentTextIn.length ? { agentTextIn } : {}) };
      logger.info(
        `[automations] step OK    id=${step.id} type=${step.type} elapsedMs=${Date.now() - t0}`,
      );
    } catch (err) {
      if (PauseStep.is(err)) {
        logger.info(
          `[automations] step PAUSED id=${step.id} type=${step.type} elapsedMs=${Date.now() - t0} reason=${err.message}`,
        );
      } else {
        logger.error(
          `[automations] step FAIL  id=${step.id} type=${step.type} elapsedMs=${Date.now() - t0} err=${err instanceof Error ? err.message : String(err)}`,
        );
      }
      throw err;
    }
  }

  private async seriesIdFor(automationId: string): Promise<string> {
    const workflow = await repositories.workflows.findById(automationId);
    return workflow?.automationSeriesId ?? automationId;
  }
}

function findPlaceholderShapedValue(value: unknown, path = ''): string | null {
  if (typeof value === 'string') return VARIABLE_REF_REGEX.test(value) ? path || '(root)' : null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findPlaceholderShapedValue(value[i], `${path}[${i}]`);
      if (hit !== null) return hit;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const hit = findPlaceholderShapedValue(v, path ? `${path}.${k}` : k);
      if (hit !== null) return hit;
    }
  }
  return null;
}

function triggerChannelIdOf(data: Record<string, unknown>): string | null {
  const direct = data['channelId'];
  if (typeof direct === 'string' && direct) return direct;
  for (const key of ['ticket', 'message', 'email', 'conversation', 'channel']) {
    const nested = data[key];
    if (nested && typeof nested === 'object') {
      const id = (nested as Record<string, unknown>)[key === 'channel' ? 'id' : 'channelId'];
      if (typeof id === 'string' && id) return id;
    }
  }
  return null;
}
