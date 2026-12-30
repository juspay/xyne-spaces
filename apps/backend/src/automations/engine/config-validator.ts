import { z } from 'zod';
import type {
  AutomationConfig,
  AutomationStepConfig,
  ConditionalStepConfig,
  SwitchStepConfig,
  Condition,
} from '../types/automation-config';
import {
  getVariableRefInnerSchema,
  MAX_SCHEDULE_OFFSET_MINUTES,
  ScheduleOffsetSchema,
  scheduleOffsetMs,
} from '../types/automation-config';
import { BusinessHoursSchema, fitsWithinMaxWait } from '../util/business-hours';
import { ControlFlowStepType } from '../types/known-types';
import { ValidationIssueCode } from '../types/validation';
import type { ValidationIssue, ValidationResult } from '../types/validation';
import type { TriggerRegistry } from '../triggers/trigger-registry';
import type { StepRegistry } from '../steps/step-registry';
import { collectRefs, extractRefPath, isPureRef } from '../util/variable-ref';
import { WEBHOOK_EVENT } from '../triggers/webhook.trigger';
import { buildAskJevOutputSchema } from '../steps/ask-jev.step';
import { workflowTransitRequired } from '@/workflowsV2/encryption/workflowTransit';
import { agentTextNotKept, agentTextRefused, takesAgentText, wholeAnswerRefused } from './agent-text';
import { ConditionOperator } from '../types/operators';

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function declaredLeafToZod(type: string): z.ZodTypeAny {
  switch (type) {
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'array':
      return z.array(z.unknown());
    case 'object':
      return z.record(z.string(), z.unknown());
    case 'secret':
    case 'string':
    default:
      return z.string();
  }
}

function declaredToZod(declaredRaw: unknown): z.ZodTypeAny {
  if (!declaredRaw || typeof declaredRaw !== 'object' || Array.isArray(declaredRaw)) {
    return z.record(z.string(), z.unknown());
  }
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, value] of Object.entries(declaredRaw as Record<string, unknown>)) {
    if (typeof value === 'string') {
      shape[key] = declaredLeafToZod(value);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      shape[key] = declaredToZod(value);
    }
  }
  return z.object(shape).passthrough();
}

function buildWebhookTriggerOutputSchema(triggerConfig: unknown): z.ZodTypeAny {
  const cfg = (triggerConfig ?? {}) as { bodySchema?: unknown; headerSchema?: unknown };
  return z
    .object({
      body: declaredToZod(cfg.bodySchema),
      headers: declaredToZod(cfg.headerSchema),
      receivedAt: z.string(),
    })
    .passthrough();
}

/** What a webhook with an agent's text in its body answers: the reply's text isn't kept. */
const StatusOnlySchema = z.object({ status: z.number(), ok: z.boolean() });

function buildWebhookActionOutputSchema(stepConfig: unknown): z.ZodTypeAny {
  const cfg = (stepConfig ?? {}) as { responseSchema?: unknown };
  return z
    .object({
      status: z.number(),
      ok: z.boolean(),
      responseBody: z.string(),
      responseJson: declaredToZod(cfg.responseSchema).nullable(),
    })
    .passthrough();
}

/** The operators the encryption service can answer on an agent's text (condition-evaluator.ts), and whether there is one. */
const AGENT_TEXT_OPERATORS: readonly ConditionOperator[] = [
  ConditionOperator.CONTAINS,
  ConditionOperator.EQ,
  ConditionOperator.NEQ,
  ConditionOperator.STARTS_WITH,
  ConditionOperator.EXISTS,
];

/** Output schemas of agent steps: their texts are encrypted. */
const agentAnswers = new WeakSet<z.ZodTypeAny>();

/** Marks a step's setting that holds an agent's text, among the schemas of what later steps can refer to. */
const sealedInputKey = (stepId: string, field: string): string => `${stepId}.input.${field}:sealed`;

/** Whether a declared answer (or part of one) is a text, or an object with one in it. */
function declaresText(schema: z.ZodTypeAny): boolean {
  if (schema instanceof z.ZodObject) return Object.values(schema.shape as Record<string, z.ZodTypeAny>).some(declaresText);
  return schema instanceof z.ZodString;
}

function buildRunAgentOutputSchema(stepConfig: unknown): z.ZodTypeAny {
  const cfg = (stepConfig ?? {}) as { outputSchema?: unknown };
  const schema = declaredToZod(cfg.outputSchema);
  agentAnswers.add(schema);
  return schema;
}

/** Strips one optional/nullable/default wrapper, or returns null when `schema` is not one. */
function unwrapModifier(schema: z.ZodTypeAny): z.ZodTypeAny | null {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodPrefault
  ) {
    return schema.unwrap() as z.ZodTypeAny;
  }
  return null;
}

function unwrapModifiers(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current = schema;
  for (let inner = unwrapModifier(current); inner; inner = unwrapModifier(current)) {
    current = inner;
  }
  return current;
}

function walkSchemaPath(schema: z.ZodTypeAny, segments: string[]): z.ZodTypeAny | null {
  if (segments.some(s => FORBIDDEN_KEYS.has(s))) return null;

  let current: z.ZodTypeAny = schema;

  for (const segment of segments) {
    current = unwrapModifiers(current);

    if (current instanceof z.ZodObject) {
      const next = (current.shape as Record<string, z.ZodTypeAny>)[segment];
      if (next) {
        current = next;
      } else {
        // `.passthrough()` is a catchall of z.unknown(); `.strict()` is z.never().
        const catchall = current.def.catchall as z.ZodTypeAny | undefined;
        if (catchall && !(catchall instanceof z.ZodNever)) {
          current = catchall;
        } else {
          return null;
        }
      }
    } else if (current instanceof z.ZodArray) {
      if (/^\d+$/.test(segment) || segment === '*') {
        current = current.element as z.ZodTypeAny;
      } else {
        return null;
      }
    } else if (current instanceof z.ZodRecord) {
      current = current.valueType as z.ZodTypeAny;
    } else if (current instanceof z.ZodUnion) {
      const options = current.options as z.ZodTypeAny[];
      const walked = walkSchemaPath(options[0], [segment]);
      if (!walked) return null;
      current = walked;
    } else if (current instanceof z.ZodLazy) {
      const inner = current.def.getter() as z.ZodTypeAny;
      const walked = walkSchemaPath(inner, [segment]);
      if (!walked) return null;
      current = walked;
    } else {
      return null;
    }
  }

  return unwrapModifiers(current);
}

const SCALAR_LIKE_ZOD_TYPES = new Set([
  'string',
  'number',
  'bigint',
  'boolean',
  'date',
  'enum',
  'literal',
]);

function isZodCompatible(upstream: z.ZodTypeAny, consumer: z.ZodTypeAny): boolean {
  if (consumer instanceof z.ZodUnknown || consumer instanceof z.ZodAny) return true;
  if (upstream instanceof z.ZodUnknown || upstream instanceof z.ZodAny) return true;

  // Output fields may be nullable/optional even when they are consumed as a
  // string variable. The runtime resolver safely stringifies nullish values,
  // so compare the underlying value types for reference validation.
  upstream = unwrapModifiers(upstream);
  consumer = unwrapModifiers(consumer);

  const upType = upstream.def.type;
  const conType = consumer.def.type;

  if (upType === conType) return true;

  if (SCALAR_LIKE_ZOD_TYPES.has(upType) && SCALAR_LIKE_ZOD_TYPES.has(conType)) return true;

  if (conType === 'string') return true;

  if (consumer instanceof z.ZodUnion) {
    return (consumer.options as z.ZodTypeAny[]).some(branch => isZodCompatible(upstream, branch));
  }

  return false;
}

const ZOD_HUMAN_TYPE: Record<string, string> = {
  string: 'text',
  number: 'number',
  bigint: 'number',
  boolean: 'true/false',
  date: 'date',
  array: 'list',
  object: 'object',
  enum: 'option',
  literal: 'fixed value',
  union: 'value',
  tuple: 'list',
  record: 'object',
};

function humanZodType(schema: z.ZodTypeAny): string {
  return ZOD_HUMAN_TYPE[schema.def.type] ?? 'value';
}

export class ConfigValidator {
  constructor(
    private readonly triggerRegistry: TriggerRegistry,
    private readonly stepRegistry: StepRegistry,
  ) {}

  validate(config: AutomationConfig): ValidationResult {
    const issues: ValidationIssue[] = [];
    const outputSchemas = new Map<string, z.ZodSchema>();

    if (config.trigger) {
      if (!this.triggerRegistry.has(config.trigger.type)) {
        issues.push({
          path: 'trigger.type',
          code: ValidationIssueCode.SHAPE,
          message: `Unknown trigger type "${config.trigger.type}". Is it registered?`,
        });
      } else {
        const triggerImpl = this.triggerRegistry.get(config.trigger.type);
        const result = triggerImpl.configSchema.safeParse(config.trigger.config);
        if (!result.success) {
          for (const issue of result.error.issues) {
            issues.push({
              path: `trigger.config.${issue.path.join('.')}`,
              code: ValidationIssueCode.SHAPE,
              message: issue.message,
            });
          }
        }
        if (
          triggerImpl.requiresScopeFilter !== false &&
          triggerHasFilterFields(triggerImpl.configSchema)
        ) {
          const scopeFields = triggerImpl.scopeFilterFields;
          const scoped = scopeFields
            ? hasAnyFilterIn(config.trigger.config, scopeFields)
            : hasAnyFilter(config.trigger.config);
          if (!scoped) {
            issues.push({
              path: 'trigger.config',
              code: ValidationIssueCode.SHAPE,
              message: scopeFields
                ? `Scope this automation by at least one of: ${scopeFields.join(', ')} — so it does not fire on every event.`
                : 'Add at least one filter so the automation does not fire on every event.',
            });
          }
        }
        outputSchemas.set(
          'trigger',
          triggerImpl.type === WEBHOOK_EVENT
            ? buildWebhookTriggerOutputSchema(config.trigger.config)
            : triggerImpl.outputSchema,
        );
      }
    }

    const schedule = config.schedule;
    if (schedule?.type === 'SCHEDULED' && schedule.businessHoursOnly) {
      const hours = BusinessHoursSchema.safeParse(schedule.businessHours);
      const offset = ScheduleOffsetSchema.safeParse(schedule.offset);
      if (
        !hours.success ||
        !offset.success ||
        !fitsWithinMaxWait(scheduleOffsetMs(offset.data), hours.data)
      ) {
        issues.push({
          path: 'schedule.businessHours',
          code: ValidationIssueCode.SHAPE,
          message:
            'Business hours need a working day and an end time after the start, and the wait must fit within 30 calendar days.',
        });
      }
    } else if (schedule?.type === 'SCHEDULED') {
      const offset = ScheduleOffsetSchema.safeParse(schedule.offset);
      if (!offset.success || scheduleOffsetMs(offset.data) > MAX_SCHEDULE_OFFSET_MINUTES * 60_000) {
        issues.push({
          path: 'schedule.offset',
          code: ValidationIssueCode.SHAPE,
          message: 'The schedule offset must be at most 30 days.',
        });
      }
    }

    this.walkSteps(config.steps, 'steps', outputSchemas, issues);

    return { valid: issues.length === 0, issues };
  }

  private walkSteps(
    steps: AutomationStepConfig[],
    prefix: string,
    outputSchemas: Map<string, z.ZodSchema>,
    issues: ValidationIssue[],
  ): void {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i] as AutomationStepConfig;
      const stepPath = `${prefix}[${i}]`;

      if (step.type === ControlFlowStepType.CONDITIONAL) {
        this.validateConditionalStep(step as ConditionalStepConfig, stepPath, outputSchemas, issues);
        outputSchemas.set(`${step.id}.output`, z.object({ result: z.boolean() }));
        continue;
      }

      if (step.type === ControlFlowStepType.SWITCH) {
        this.validateSwitchStep(step as SwitchStepConfig, stepPath, outputSchemas, issues);
        outputSchemas.set(`${step.id}.output`, z.object({ matchedIndex: z.number() }));
        continue;
      }

      if (!this.stepRegistry.has(step.type)) {
        issues.push({
          path: `${stepPath}.type`,
          code: ValidationIssueCode.SHAPE,
          message: `Unknown step type "${step.type}". Is it registered?`,
        });
        continue;
      }

      const stepImpl = this.stepRegistry.get(step.type);

      const shapeResult = stepImpl.configSchema.safeParse(step.config);
      if (!shapeResult.success) {
        for (const issue of shapeResult.error.issues) {
          issues.push({
            path: `${stepPath}.config.${issue.path.join('.')}`,
            code: ValidationIssueCode.SHAPE,
            message: issue.message,
          });
        }
      }

      this.validateRefs(
        step.config,
        `${stepPath}.config`,
        stepImpl.configSchema,
        outputSchemas,
        issues,
        (stepImpl as { agentTextFields?: readonly string[] }).agentTextFields ??
          (stepImpl as { unreadableTextFields?: readonly string[] }).unreadableTextFields,
      );
      const sealedInputs = workflowTransitRequired()
        ? new Set(collectRefs(step.config, 'config').filter(ref => this.isAgentText(ref.refPath, outputSchemas)).map(ref => ref.location.split(/[.[]/)[1] ?? ''))
        : new Set<string>();
      // A GET sends no body, and reads the reply as usual.
      if (step.type === 'TRIGGER_WEBHOOK' && (step.config as { method?: unknown }).method === 'GET') sealedInputs.delete('body');
      if (step.type === 'TRIGGER_WEBHOOK' && sealedInputs.has('body') && (step.config as { encoding?: unknown }).encoding === 'FORM') {
        issues.push({
          path: `${stepPath}.config.encoding`,
          code: ValidationIssueCode.TYPE_MISMATCH,
          message: "A form body can't carry an agent's text answer, which is encrypted. Use JSON or RAW encoding.",
        });
      }

      if (step.type === 'SEND_MESSAGE') {
        const attachments = (step.config as { attachments?: unknown }).attachments;
        if (Array.isArray(attachments)) {
          attachments.forEach((attachment, attachmentIndex) => {
            const paths = (attachment as { templatePaths?: unknown })?.templatePaths;
            if (!Array.isArray(paths)) return;
            paths.forEach((path, pathIndex) => {
              if (typeof path !== 'string') return;
              this.checkRef(
                `{{context.${path}}}`,
                `${stepPath}.config.attachments[${attachmentIndex}].templatePaths[${pathIndex}]`,
                outputSchemas,
                issues,
                null,
              );
              if (workflowTransitRequired() && this.isAgentText(path, outputSchemas)) {
                issues.push({
                  path: `${stepPath}.config.attachments[${attachmentIndex}].templatePaths[${pathIndex}]`,
                  code: ValidationIssueCode.TYPE_MISMATCH,
                  message: agentTextRefused('attachments', path),
                });
              }
            });
          });
        }
      }

      outputSchemas.set(`${step.id}.input`, stepImpl.configSchema);
      for (const field of sealedInputs) outputSchemas.set(sealedInputKey(step.id, field), z.never());
      outputSchemas.set(
        `${step.id}.output`,
        step.type === 'TRIGGER_WEBHOOK'
          ? sealedInputs.has('body')
            ? StatusOnlySchema
            : buildWebhookActionOutputSchema(step.config)
          : step.type === 'RUN_AGENT'
            ? buildRunAgentOutputSchema(step.config)
            : step.type === 'ASK_JEV'
              ? buildAskJevOutputSchema(step.config)
              : stepImpl.outputSchema,
      );
    }
  }

  private validateConditionalStep(
    step: ConditionalStepConfig,
    stepPath: string,
    outputSchemas: Map<string, z.ZodSchema>,
    issues: ValidationIssue[],
  ): void {
    const cfg = step.config;

    this.validateConditionRefs(cfg.condition, `${stepPath}.config.condition`, outputSchemas, issues);

    this.walkSteps(cfg.if_true, `${stepPath}.config.if_true`, new Map(outputSchemas), issues);
    if (cfg.if_false && cfg.if_false.length > 0) {
      this.walkSteps(cfg.if_false, `${stepPath}.config.if_false`, new Map(outputSchemas), issues);
    }
  }

  private validateSwitchStep(
    step: SwitchStepConfig,
    stepPath: string,
    outputSchemas: Map<string, z.ZodSchema>,
    issues: ValidationIssue[],
  ): void {
    const cfg = step.config;

    for (let i = 0; i < cfg.cases.length; i++) {
      const caseEntry = cfg.cases[i]!;
      this.validateConditionRefs(
        caseEntry.condition,
        `${stepPath}.config.cases[${i}].condition`,
        outputSchemas,
        issues,
      );
      this.walkSteps(
        caseEntry.steps,
        `${stepPath}.config.cases[${i}].steps`,
        new Map(outputSchemas),
        issues,
      );
    }

    this.walkSteps(
      cfg.default,
      `${stepPath}.config.default`,
      new Map(outputSchemas),
      issues,
    );
  }

  private validateConditionRefs(
    condition: Condition,
    path: string,
    outputSchemas: Map<string, z.ZodSchema>,
    issues: ValidationIssue[],
  ): void {
    if ('variable' in condition && 'operator' in condition) {
      this.checkRef(condition.variable, `${path}.variable`, outputSchemas, issues, null);
      this.checkAgentTextCondition(condition, path, outputSchemas, issues);
      // The value operand may itself be a variable reference (variable-to-variable
      // comparison). Validate its existence when it's a pure reference; literals
      // (numbers, booleans, plain strings) are left untouched.
      if (typeof condition.value === 'string' && isPureRef(condition.value)) {
        this.checkRef(condition.value, `${path}.value`, outputSchemas, issues, null);
      }
      return;
    }
    if ('all' in condition) {
      condition.all.forEach((child, i) =>
        this.validateConditionRefs(child, `${path}.all[${i}]`, outputSchemas, issues),
      );
      return;
    }
    if ('any' in condition) {
      condition.any.forEach((child, i) =>
        this.validateConditionRefs(child, `${path}.any[${i}]`, outputSchemas, issues),
      );
    }
  }

  /** An agent's text can only be asked about with some operators, and never be what is compared with. */
  private checkAgentTextCondition(
    condition: { variable: string; operator: ConditionOperator; value?: unknown },
    path: string,
    outputSchemas: Map<string, z.ZodSchema>,
    issues: ValidationIssue[],
  ): void {
    if (!workflowTransitRequired()) return;
    const isAgentRef = (ref: unknown): boolean =>
      typeof ref === 'string' && isPureRef(ref) && this.isAgentText(extractRefPath(ref) ?? '', outputSchemas);
    const whole = isPureRef(condition.variable) && this.agentPart(extractRefPath(condition.variable) ?? '', outputSchemas) instanceof z.ZodObject;
    const allowed = whole ? [ConditionOperator.EXISTS] : AGENT_TEXT_OPERATORS;
    if (isAgentRef(condition.variable) && !allowed.includes(condition.operator)) {
      issues.push({
        path: `${path}.operator`,
        code: ValidationIssueCode.TYPE_MISMATCH,
        message: `"${condition.operator}" can't be checked on an agent's text answer, which is encrypted. Use contains, equals, not equals or starts with, or have the agent answer a number or true/false.`,
      });
    }
    if (isAgentRef(condition.value)) {
      issues.push({
        path: `${path}.value`,
        code: ValidationIssueCode.TYPE_MISMATCH,
        message: "A condition can't compare with an agent's text answer, which is encrypted. Compare with a fixed value.",
      });
    }
  }

  private validateRefs(
    config: Record<string, unknown>,
    prefix: string,
    configSchema: z.ZodSchema,
    outputSchemas: Map<string, z.ZodSchema>,
    issues: ValidationIssue[],
    unreadableTextFields?: readonly string[],
  ): void {
    for (const { refPath, location } of collectRefs(config, prefix)) {
      const consumerInner = this.getConsumerInnerSchema(configSchema, location, prefix);
      this.checkRef(`{{context.${refPath}}}`, location, outputSchemas, issues, consumerInner);
      const setting = location.slice(prefix.length + 1);
      if (workflowTransitRequired() && !takesAgentText(setting, unreadableTextFields) && this.isAgentText(refPath, outputSchemas)) {
        issues.push({ path: location, code: ValidationIssueCode.TYPE_MISMATCH, message: agentTextRefused(setting, refPath) });
      }
      const raw = config[setting];
      if (workflowTransitRequired() && takesAgentText(setting, unreadableTextFields) && typeof raw === 'string' && isPureRef(raw) && this.agentPart(refPath, outputSchemas) instanceof z.ZodObject && this.isAgentText(refPath, outputSchemas)) {
        issues.push({ path: location, code: ValidationIssueCode.TYPE_MISMATCH, message: wholeAnswerRefused(setting, refPath) });
      }
    }
  }

  /** Whether a ref names a text of an agent's answer, as the agent step declares it. */
  private isAgentText(refPath: string, outputSchemas: Map<string, z.ZodSchema>): boolean {
    const part = this.agentPart(refPath, outputSchemas);
    return !!part && declaresText(part);
  }

  /** The part of an agent's declared answer that a ref names; null for any other ref. */
  private agentPart(refPath: string, outputSchemas: Map<string, z.ZodSchema>): z.ZodTypeAny | null {
    const [step = '', ...rest] = refPath.replace(/^context\./, '').split('.');
    if (rest[0] === 'input') return null;
    const answer = outputSchemas.get(`${step}.output`) as z.ZodTypeAny | undefined;
    if (!answer || !agentAnswers.has(answer)) return null;
    return walkSchemaPath(answer, rest[0] === 'output' ? rest.slice(1) : rest);
  }

  private checkRef(
    refString: string,
    location: string,
    outputSchemas: Map<string, z.ZodSchema>,
    issues: ValidationIssue[],
    consumerInnerSchema: z.ZodTypeAny | null,
  ): void {
    const inner = refString.match(/^\{\{(?:context\.)?([^}]+)\}\}$/);
    if (!inner || !inner[1]) return;

    const refPath = inner[1];
    const segments = refPath.split('.');
    const sourceKey = segments[0];
    if (!sourceKey) return;

    let resolverKey: string;
    let pathSegments: string[];
    if (sourceKey === 'trigger') {
      resolverKey = 'trigger';
      pathSegments = segments.slice(1);
    } else if (sourceKey === 'automation') {
      return;
    } else {
      const role = segments[1];
      if (role === 'input' || role === 'output') {
        resolverKey = `${sourceKey}.${role}`;
        pathSegments = segments.slice(2);
      } else {
        resolverKey = `${sourceKey}.output`;
        pathSegments = segments.slice(1);
      }
    }

    if (!outputSchemas.has(resolverKey)) {
      issues.push({
        path: location,
        code: ValidationIssueCode.FORWARD_REFERENCE,
        message: `"${refString}" references "${sourceKey}" which is not yet available at this point in the automation (forward reference, or unknown step / trigger ID).`,
      });
      return;
    }

    const sourceSchema = outputSchemas.get(resolverKey)!;
    const leafSchema = walkSchemaPath(sourceSchema, pathSegments);

    if (leafSchema === null) {
      issues.push({
        path: location,
        code: ValidationIssueCode.UNKNOWN_REFERENCE,
        message: `"${refString}" — path "${pathSegments.join('.')}" does not exist in the schema of "${resolverKey}".`,
      });
      return;
    }

    if (resolverKey.endsWith('.input') && (pathSegments[0] ? outputSchemas.has(sealedInputKey(sourceKey, pathSegments[0])) : [...outputSchemas.keys()].some(key => key.startsWith(`${sourceKey}.input.`) && key.endsWith(':sealed')))) {
      issues.push({ path: location, code: ValidationIssueCode.TYPE_MISMATCH, message: agentTextNotKept(refPath) });
      return;
    }

    if (consumerInnerSchema !== null) {
      if (!isZodCompatible(leafSchema, consumerInnerSchema)) {
        issues.push({
          path: location,
          code: ValidationIssueCode.TYPE_MISMATCH,
          message: `"${refString}" is a ${humanZodType(leafSchema)} but this field expects a ${humanZodType(consumerInnerSchema)}.`,
        });
      }
    }
  }

  private getConsumerInnerSchema(
    configSchema: z.ZodSchema,
    location: string,
    prefix: string,
  ): z.ZodTypeAny | null {
    const relative = location.startsWith(prefix + '.')
      ? location.slice(prefix.length + 1)
      : location.slice(prefix.length);
    if (!relative) return null;

    const segments = relative
      .replace(/\[(\d+)\]/g, '.$1')
      .split('.')
      .filter(Boolean);

    const leafSchema = walkSchemaPath(configSchema as z.ZodTypeAny, segments);
    if (!leafSchema) return null;
    return getVariableRefInnerSchema(leafSchema);
  }
}

function triggerHasFilterFields(schema: z.ZodTypeAny): boolean {
  if (schema instanceof z.ZodObject) {
    return Object.keys((schema as z.ZodObject<z.ZodRawShape>).shape).length > 0;
  }
  return true;
}

function isMeaningfulFilterValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'boolean') return false;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'number') return true;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return false;
}

/** True if at least one of the named scope fields holds a meaningful value. */
function hasAnyFilterIn(config: unknown, fields: readonly string[]): boolean {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false;
  const record = config as Record<string, unknown>;
  return fields.some(field => isMeaningfulFilterValue(record[field]));
}

function hasAnyFilter(config: unknown): boolean {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false;
  for (const value of Object.values(config as Record<string, unknown>)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean') continue;
    if (typeof value === 'string') {
      if (value.length > 0) return true;
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length > 0) return true;
      continue;
    }
    if (typeof value === 'number') return true;
    if (typeof value === 'object') {
      if (Object.keys(value).length > 0) return true;
      continue;
    }
  }
  return false;
}
